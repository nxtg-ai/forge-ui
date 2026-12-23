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

/** Shell bodies for the stub worker. */
const STUBS = {
  "exits with code 2 before it is ready": "exit 2",
  "starts and never reports ready": "exec sleep 600",
  "reports ready, then crashes, over and over": `echo '${READY}'; sleep 0.2; exit 2`,
  "runs normally": `echo '${READY}'; while read -r line; do case "$line" in *shutdown*) exit 0;; esac; done`,
};

let root: string | undefined;
let server: ChildProcess | undefined;
let client: WebSocket | undefined;

afterEach(async () => {
  client?.terminate();
  client = undefined;
  if (server?.pid && server.exitCode === null) {
    const gone = new Promise((resolve) => server!.once("exit", resolve));
    // The server leads its own process group, so this takes the stub workers with it.
    process.kill(-server.pid, "SIGKILL");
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

describe("governance broadcasts with the worker pool on (#130)", () => {
  it.each(Object.entries(STUBS))("reach a client when the worker %s", async (_name, body) => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "forge-pool-broadcast-"));
    const project = path.join(root, "project");
    const bin = path.join(root, "bin");
    fs.mkdirSync(project);
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "codex"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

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
});
