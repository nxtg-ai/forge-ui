// @vitest-environment node
/**
 * The real server on a computer with Codex and without Claude Code: it starts no worker, takes no task,
 * and says why in one sentence.
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { POOL_OFF } from "../routes/workers";

const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
const REPO_ROOT = path.resolve(__dirname, "../../..");
const SECRET = "x".repeat(64);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "forge-pool-off-")));
const [PROJECT, HOME, BIN] = ["project", "home", "bin"].map((name) => path.join(dir, name));
const RAN = path.join(dir, "codex-ran");
let child: ChildProcess;
let port: number;

const call = async (method: string, at: string, body?: object) => {
  const answer = await fetch(`http://127.0.0.1:${port}/api${at}`, {
    method,
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return [answer.status, (await answer.json()) as { data?: object; error?: string }] as const;
};

beforeAll(async () => {
  for (const folder of [PROJECT, HOME, BIN]) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(BIN, "codex"), `#!/bin/sh\necho "$@" >> '${RAN}'\nsleep 60\n`, { mode: 0o755 });
  port = await new Promise<number>((ok) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => ok(free));
    });
  });
  child = spawn(path.join(REPO_ROOT, "node_modules/.bin/tsx"), [path.join(REPO_ROOT, "src/server/api-server.ts")], {
    cwd: PROJECT,
    env: { PATH: `${BIN}:${process.env.PATH}`, HOME, TMPDIR: dir, PORT: String(port), FORGE_UI_SECRET: SECRET, FORGE_BIN: "/nonexistent/forge", NODE_ENV: "test" },
    stdio: "ignore",
    detached: true,
  });
  for (const until = Date.now() + 45_000; Date.now() < until; ) {
    if ((await call("GET", "/runspaces").catch(() => [0]))[0] === 200) return;
    await new Promise((next) => setTimeout(next, 200));
  }
  throw new Error("The server did not start");
}, 60_000);
afterAll(async () => {
  const gone = new Promise((done) => child.once("exit", done));
  process.kill(-child.pid!, "SIGKILL");
  await gone;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

it("starts no worker, takes no task and says why", async () => {
  // Longer than the start of a worker takes.
  await new Promise((next) => setTimeout(next, 2_000));
  expect(await call("GET", "/workers")).toMatchObject([200, { data: { status: "stopped", workers: [], off: POOL_OFF } }]);
  for (const [at, body] of [["/workers/init", {}], ["/workers/scale/up", {}], ["/workers/tasks", { type: "agent", command: "Mend the door" }]] as const) {
    expect(await call("POST", at, body)).toMatchObject([503, { error: POOL_OFF }]);
  }
  expect(POOL_OFF.match(/\.(\s|$)/g)).toHaveLength(1);
  expect(fs.existsSync(RAN)).toBe(false);
  expect(fs.existsSync(path.join(PROJECT, ".claude/agent-workers"))).toBe(false);
}, 30_000);
