// @vitest-environment node
/**
 * Crash accounting with real child processes (no child_process mock).
 *
 * NEXUS: DIRECTIVE-NXTG-20261014-15, forge-pm F1. AgentWorker emitted "crashed"
 * on every exit, terminate() included, so idle-worker removals counted as
 * crashes and /api/workers/health read unhealthy on a healthy pool.
 */

import { describe, it, expect, afterEach, beforeAll, afterAll, vi } from "vitest";
import express from "express";
import request from "supertest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
// The shared setup mocks fs; these workers need real files and real processes.
vi.unmock("fs");

import { AgentWorkerPool } from "../AgentWorkerPool";
import { createWorkerRoutes } from "../../routes/workers";
import type { RouteContext } from "../../route-context";

const READY = JSON.stringify({ type: "ready", id: "ready", timestamp: 0, payload: null });

// Stays up until the pool sends its shutdown control message.
const STEADY_WORKER = `
process.stdout.write(${JSON.stringify(READY + "\n")});
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { buf += d; if (buf.includes('"shutdown"')) process.exit(0); });
setInterval(() => {}, 1000);
`;

// Reports ready, then dies with exit code 2 (the codex --agent shape).
const CRASHING_WORKER = `
process.stdout.write(${JSON.stringify(READY + "\n")});
setTimeout(() => process.exit(2), 50);
`;

// Exits before it ever reports ready.
const NEVER_READY_WORKER = `process.exit(2);`;

// Ready the first time each worker folder is used; every later start exits before ready.
const FAILS_TO_RESTART_WORKER = `
const fs = require("fs");
if (fs.existsSync("started")) process.exit(2);
fs.writeFileSync("started", "");
process.stdout.write(${JSON.stringify(READY + "\n")});
setTimeout(() => process.exit(2), 50);
`;

// Records its pid in `starts.log`, stays up until it is told to shut down, never reports ready.
const HANGS_BEFORE_READY = `
require("fs").appendFileSync(__dirname + "/starts.log", process.pid + "\\n");
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { buf += d; if (buf.includes('"shutdown"')) process.exit(0); });
setInterval(() => {}, 1000);
`;

// First start in a worker folder: ready, then a crash. The restart hangs before ready.
const HANGS_ON_RESTART = `
const fs = require("fs");
if (!fs.existsSync("started")) {
  fs.appendFileSync(__dirname + "/starts.log", process.pid + "\\n");
  fs.writeFileSync("started", "");
  process.stdout.write(${JSON.stringify(READY + "\n")});
  setTimeout(() => process.exit(2), 50);
} else {
  require("./hangs.cjs");
}
`;

let dir: string;
let pool: AgentWorkerPool | null = null;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-pool-crash-"));
  fs.writeFileSync(path.join(dir, "steady.cjs"), STEADY_WORKER);
  fs.writeFileSync(path.join(dir, "crashing.cjs"), CRASHING_WORKER);
  fs.writeFileSync(path.join(dir, "never-ready.cjs"), NEVER_READY_WORKER);
  fs.writeFileSync(path.join(dir, "fails-to-restart.cjs"), FAILS_TO_RESTART_WORKER);
  fs.writeFileSync(path.join(dir, "hangs.cjs"), HANGS_BEFORE_READY);
  fs.writeFileSync(path.join(dir, "hangs-on-restart.cjs"), HANGS_ON_RESTART);
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

afterEach(async () => {
  if (pool) await pool.shutdown();
  pool = null;
  // Only a failing test leaves one of these alive.
  for (const pid of startedPids()) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  fs.rmSync(path.join(dir, "starts.log"), { force: true });
});

/** Every process the `hangs` workers started, oldest first. */
function startedPids(): number[] {
  const file = path.join(dir, "starts.log");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").trim().split("\n").map(Number);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The pool is stopped, its processes are gone, and it stays that way. */
async function expectStopped(p: AgentWorkerPool, starts: number): Promise<void> {
  // Longer than a new worker needs to start.
  await new Promise((r) => setTimeout(r, 1_000));
  expect(startedPids()).toHaveLength(starts);
  expect(startedPids().filter(isAlive)).toEqual([]);
  expect(p.getStatus().status).toBe("stopped");
  expect(p.getMetrics().totalWorkers).toBe(0);
}

function makePool(script: string, workers: number): AgentWorkerPool {
  return new AgentWorkerPool({
    minWorkers: 1,
    maxWorkers: 10,
    initialWorkers: workers,
    scaleInterval: 3_600_000,
    healthCheckInterval: 3_600_000,
    spawnConfig: {
      mode: "spawn",
      command: process.execPath,
      args: [path.join(dir, script)],
      communicationProtocol: "jsonlines",
    },
  });
}

async function healthStatus(p: AgentWorkerPool): Promise<string> {
  const app = express();
  app.use("/api/workers", createWorkerRoutes({ getWorkerPool: () => p } as unknown as RouteContext));
  const res = await request(app).get("/api/workers/health");
  return res.body.data.status;
}

async function waitFor(cond: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("worker pool crash accounting (real processes)", () => {
  it("does not count three scale-downs as crashes; health stays healthy", async () => {
    pool = makePool("steady.cjs", 4);
    await pool.initialize();
    expect(pool.getMetrics().totalWorkers).toBe(4);

    for (let i = 0; i < 3; i += 1) await pool.scaleDown(1);
    // Give any (wrong) "crashed" handlers a chance to run.
    await new Promise((r) => setTimeout(r, 200));

    expect(pool.getMetrics().totalWorkers).toBe(1);
    expect(pool.getMetrics().recentCrashes).toBe(0);
    expect(pool.getStatus().status).toBe("running");
    expect(await healthStatus(pool)).toBe("healthy");
  }, 30_000);

  it("still reads unhealthy during a real crash loop", async () => {
    // Three workers that each die once. (A restart after a crash waits up to
    // 5 s for the dead process, so one worker would take ~15 s to crash 3 times.)
    pool = makePool("crashing.cjs", 3);
    await pool.initialize();

    await waitFor(() => pool!.getMetrics().recentCrashes >= 3, 10_000);

    expect(await healthStatus(pool)).toBe("unhealthy");
    // The pool status itself settles at its health tick.
    await (pool as unknown as { checkHealth(): Promise<void> }).checkHealth();
    expect(pool.getStatus().status).toBe("degraded");
  }, 30_000);

  // #130: initialize() used to wait up to an hour for a worker that had already exited.
  it("finishes starting, degraded, when every worker exits before it is ready", async () => {
    pool = makePool("never-ready.cjs", 3);
    await pool.initialize();

    expect(pool.getMetrics().totalWorkers).toBe(0);
    expect(pool.getMetrics().recentCrashes).toBe(3);
    expect(pool.getStatus().status).toBe("degraded");
    expect(await healthStatus(pool)).toBe("unhealthy");
  }, 30_000);

  it("finishes starting when the worker command does not exist", async () => {
    pool = makePool("never-ready.cjs", 1);
    pool["config"].spawnConfig!.command = path.join(dir, "no-such-command");
    await pool.initialize();

    expect(pool.getMetrics().totalWorkers).toBe(0);
    expect(pool.getStatus().status).toBe("degraded");
  }, 30_000);

  it("drops a worker whose restart exits before it is ready, and counts both exits", async () => {
    pool = makePool("fails-to-restart.cjs", 1);
    pool["config"].minWorkers = 0;
    await pool.initialize();
    expect(pool.getMetrics().totalWorkers).toBe(1);

    // The restart after a crash first waits up to 5 s for the dead process.
    await waitFor(() => pool!.getMetrics().totalWorkers === 0, 20_000);
    expect(pool.getMetrics().recentCrashes).toBe(2);
    // At once, not at the next health tick (an hour away here).
    expect(pool.getStatus().status).toBe("degraded");
  }, 30_000);

  it("is degraded after a failed start even when the minimum is zero", async () => {
    pool = makePool("never-ready.cjs", 1);
    pool["config"].minWorkers = 0;
    await pool.initialize();

    expect(pool.getMetrics().totalWorkers).toBe(0);
    expect(pool.getStatus().status).toBe("degraded");
  }, 30_000);
});

// Review of #149: a shutdown must reach workers that are between processes.
describe("worker pool shutdown (real processes)", () => {
  it("stops a worker that has not reported ready", async () => {
    pool = makePool("hangs.cjs", 2);
    const starting = pool.initialize();
    await waitFor(() => startedPids().length === 2, 10_000);

    await pool.shutdown();
    await starting;

    await expectStopped(pool, 2);
  }, 30_000);

  it("does not replace a crashed worker whose restart it interrupts", async () => {
    pool = makePool("hangs-on-restart.cjs", 1);
    await pool.initialize();
    // The restart after a crash first waits up to 5 s for the dead process.
    await waitFor(() => startedPids().length === 2, 20_000);

    await pool.shutdown();

    await expectStopped(pool, 2);
  }, 40_000);

  it("does not restart a crashed worker that was still waiting to restart", async () => {
    pool = makePool("hangs-on-restart.cjs", 1);
    await pool.initialize();
    await waitFor(() => pool!.getMetrics().recentCrashes === 1, 10_000);

    await pool.shutdown();

    await expectStopped(pool, 1);
  }, 40_000);
});
