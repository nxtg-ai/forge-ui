// @vitest-environment node
/**
 * Governance broadcasts reach a connected client whatever state the worker pool is in, and a worker
 * that never starts does not hold up server startup (#130).
 *
 * The legacy-path test counts log lines, and only after "All services initialized successfully".
 * Startup used to wait for the pool, and the pool waited up to an hour for a worker that had already
 * exited, so that line never came and the test read "0 broadcasts" while the broadcasts were fine.
 * This test therefore reads what a WebSocket client receives, not the log.
 *
 * Workers are stubs named `codex` on a PATH that holds nothing but the stub and the system folders:
 * no real agent CLI can start.
 *
 * NEXUS: DIRECTIVE-NXTG-20261223-02 part C.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocket } from "ws";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

const REPO_ROOT = path.resolve(__dirname, "../../..");
const SERVER_ENTRY = path.join(REPO_ROOT, "src/server/api-server.ts");
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const SECRET = "test-secret-0123456789abcdef0123456789abcdef";
const AUTH = { authorization: `Bearer ${SECRET}` };
const READY = '{"type":"ready","id":"ready","timestamp":0,"payload":null}';

/** The pool starts this many workers (DEFAULT_POOL_CONFIG.initialWorkers). */
const WORKERS = 5;

/** What the stub worker does, and what the pool must look like for the case to be the one it names. */
const STATES = [
  { name: "exits with code 2 before it is ready", body: "exit 2", statuses: ["degraded"], workers: 0, launches: WORKERS },
  { name: "starts and never reports ready", body: "exec sleep 600", statuses: ["starting"], workers: 0, launches: WORKERS },
  {
    name: "reports ready, then crashes, over and over",
    body: `echo '${READY}'; sleep 0.2; exit 2`,
    // The health check every 30 s turns a crash loop into "degraded".
    statuses: ["running", "degraded"],
    workers: WORKERS,
    // More than the first round: the crashed workers were started again.
    launches: WORKERS + 1,
  },
  {
    name: "runs normally",
    body: `echo '${READY}'; while read -r line; do case "$line" in *shutdown*) exit 0;; esac; done`,
    statuses: ["running"],
    workers: WORKERS,
    launches: WORKERS,
  },
];

let root: string | undefined;
let server: ChildProcess | undefined;
let client: WebSocket | undefined;

afterEach(async () => {
  client?.terminate();
  client = undefined;
  if (server?.pid) {
    const running = server.exitCode === null && server.signalCode === null;
    const gone = running ? new Promise((resolve) => server!.once("exit", resolve)) : undefined;
    // The server leads its own process group, so this takes the stub workers with it, also when
    // the server has already ended and left some behind.
    try {
      process.kill(-server.pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
    await gone;
  }
  server = undefined;
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  root = undefined;
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

async function waitFor(what: string, cond: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Write a state file the way the server does: stage, then rename over the target. */
function atomicWrite(file: string, mutate: (state: Record<string, any>) => void): void {
  const state = JSON.parse(fs.readFileSync(file, "utf-8"));
  mutate(state);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

interface Running {
  project: string;
  port: number;
  /** Pids of the stub workers launched so far. */
  launched: () => number[];
}

/** Start the real server with a stub `codex` and wait until its startup has finished. */
async function startServer(stubBody: string): Promise<Running> {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "forge-pool-broadcast-"));
  const project = path.join(root, "project");
  const bin = path.join(root, "bin");
  const launches = path.join(root, "launches.log");
  fs.mkdirSync(path.join(project, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(project, ".claude/governance.json"), JSON.stringify({ version: 1, constitution: { directive: "Ours", confidence: 40 }, workstreams: [] }));
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "codex"), `#!/bin/sh\necho $$ >> '${launches}'\n${stubBody}\n`, { mode: 0o755 });

  let log = "";
  const port = await freePort();
  server = spawn(process.execPath, ["--import", TSX, SERVER_ENTRY], {
    cwd: project,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      HOME: root,
      PATH: `${bin}:/usr/bin:/bin`,
      PORT: String(port),
      FORGE_BACKEND: "codex",
      FORGE_BIN: "/nonexistent/definitely-not-forge",
      FORGE_UI_SECRET: SECRET,
    },
  });
  const capture = (chunk: Buffer) => { log += chunk.toString(); };
  server.stdout!.on("data", capture);
  server.stderr!.on("data", capture);

  // Startup finishes with a worker that never becomes ready, too.
  await waitFor("startup to finish", () => log.includes("All services initialized successfully"), 60_000);

  const launched = () =>
    fs.existsSync(launches) ? fs.readFileSync(launches, "utf-8").trim().split("\n").map(Number) : [];
  return { project, port, launched };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("governance broadcasts with the worker pool on (#130)", () => {
  it.each(STATES)("reach a client when the worker $name", async ({ body, statuses, workers, launches }) => {
    const { project, port, launched } = await startServer(body);

    // The stub really ran and the pool is in the state this case is about. A restart after a crash
    // first waits up to 5 s for the dead process.
    await waitFor(`${launches} worker launches`, () => launched().length >= launches, 20_000);
    let pool: { status: string; workers: unknown[] } | undefined;
    const poolSettled = async () => {
      const res = await fetch(`http://127.0.0.1:${port}/api/workers`, { headers: AUTH });
      pool = ((await res.json()) as { data: typeof pool }).data;
      return statuses.includes(pool!.status) && pool!.workers.length === workers;
    };
    for (let tries = 0; tries < 50 && !(await poolSettled()); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(statuses).toContain(pool!.status);
    expect(pool!.workers).toHaveLength(workers);

    const states: Record<string, any>[] = [];
    const issued = await fetch(`http://127.0.0.1:${port}/api/ws-token`, { method: "POST", headers: AUTH });
    const { token } = ((await issued.json()) as { data: { token: string } }).data;
    client = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`, { headers: AUTH });
    client.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === "governance.update") states.push(message.payload);
    });
    await new Promise((resolve, reject) => {
      client!.once("open", resolve);
      client!.once("error", reject);
    });

    const constitution = path.join(project, ".claude/governance.json");
    const runtime = path.join(project, ".forge/governance-runtime.json");
    // Three rounds, because a watcher can survive one atomic rewrite and be deaf after it.
    for (const round of [1, 2, 3]) {
      atomicWrite(constitution, (s) => { s.constitution.confidence = 80 + round; });
      await waitFor(`constitution edit ${round}`, () => states.some((s) => s?.constitution?.confidence === 80 + round), 10_000);
      atomicWrite(runtime, (s) => { s.metadata = { ...s.metadata, sessionId: `round-${round}` }; });
      await waitFor(`runtime edit ${round}`, () => states.some((s) => s?.metadata?.sessionId === `round-${round}`), 10_000);
    }
  }, 120_000);

  // Review of #149: the server no longer waits for the pool, so it can be told to stop while
  // workers are still starting. They must not outlive it.
  it("leaves no worker behind when the server stops while workers are still starting", async () => {
    const { launched } = await startServer("exec sleep 600");
    await waitFor("all workers to launch", () => launched().length === WORKERS, 20_000);
    expect(launched().filter(isAlive)).toHaveLength(WORKERS);

    server!.kill("SIGTERM");

    // A worker that ignores the shutdown message is killed after 5 s.
    await waitFor("the workers to end", () => !launched().some(isAlive), 20_000);
    expect(launched()).toHaveLength(WORKERS);
  }, 120_000);
});
