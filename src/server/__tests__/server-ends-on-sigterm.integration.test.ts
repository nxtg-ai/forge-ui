// @vitest-environment node
/**
 * The server ends when it is told to (SIGTERM), whatever page is open.
 *
 * server.close() waits for every open connection. Nothing closed the Terminal's, so with one open
 * the server went on running and answering until the page was closed.
 *
 * NEXUS: GoPMO 1.18.7.7.49 (dx3-pm al:2dfc0821b032c5a8).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocket } from "ws";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

const SERVER_ENTRY = path.resolve(__dirname, "../api-server.ts");
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const SECRET = randomBytes(32).toString("hex");
const AUTH = { authorization: `Bearer ${SECRET}` };

let root: string | undefined;
let server: ChildProcess | undefined;
let client: WebSocket | undefined;
let silent: net.Socket | undefined;

const running = () => server?.pid !== undefined && server.exitCode === null && server.signalCode === null;

afterEach(async () => {
  client?.terminate();
  silent?.destroy();
  if (running()) {
    const gone = new Promise((resolve) => server!.once("exit", resolve));
    server!.kill("SIGKILL");
    await gone;
  }
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  root = server = client = silent = undefined;
});

async function waitFor(what: string, cond: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function startServer(): Promise<number> {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "forge-sigterm-"));
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  const port = await new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
  let log = "";
  server = spawn(process.execPath, ["--import", TSX, SERVER_ENTRY], {
    cwd: project,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      HOME: root,
      PATH: "/usr/bin:/bin",
      SHELL: "/bin/bash",
      PORT: String(port),
      FORGE_BIN: "/nonexistent/definitely-not-forge",
      FORGE_UI_SECRET: SECRET,
    },
  });
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk: Buffer) => { log += chunk.toString(); });
  await waitFor("startup to finish", () => log.includes("All services initialized successfully"), 60_000);
  return port;
}

async function wsToken(port: number): Promise<string> {
  const issued = await fetch(`http://127.0.0.1:${port}/api/ws-token`, { method: "POST", headers: AUTH });
  return encodeURIComponent(((await issued.json()) as { data: { token: string } }).data.token);
}

/** Tell the server to end and return how long it took. */
async function stop(ms: number): Promise<number> {
  const told = Date.now();
  server!.kill("SIGTERM");
  await waitFor("the server to end", () => !running(), ms);
  return Date.now() - told;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("the server ends on SIGTERM", () => {
  it("with an open Terminal, and takes its shell with it", async () => {
    const port = await startServer();
    client = new WebSocket(`ws://127.0.0.1:${port}/terminal?token=${await wsToken(port)}`, { headers: AUTH });
    let hasSession = false;
    client.on("message", (raw) => { hasSession ||= JSON.parse(raw.toString()).type === "session"; });
    await waitFor("the session message", () => hasSession, 15_000);
    const pidFile = path.join(root!, "shell-pid");
    client.send(JSON.stringify({ type: "input", data: `echo $$ > ${pidFile}\r` }));
    await waitFor("the shell to answer", () => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf-8").endsWith("\n"), 15_000);
    const shell = Number(fs.readFileSync(pidFile, "utf-8"));
    expect(isAlive(shell)).toBe(true);

    await stop(2_500); // less than the limit for a silent page: the Terminal was really closed
    expect(server!.exitCode).toBe(0);
    await waitFor("the shell to end", () => !isAlive(shell), 5_000);
  }, 120_000);

  it("within a few seconds when a page never answers", async () => {
    const port = await startServer();
    const token = await wsToken(port);
    // A page on a sleeping laptop: the connection stands and nobody answers on it.
    let answer = "";
    silent = net.connect(port, "127.0.0.1");
    silent.on("data", (chunk) => { answer += chunk.toString("latin1"); });
    silent.on("error", () => {});
    silent.write(
      `GET /ws?token=${token} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${SECRET}\r\nUpgrade: websocket\r\n` +
        "Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " +
        `${randomBytes(16).toString("base64")}\r\n\r\n`,
    );
    await waitFor("the connection", () => answer.includes("101 Switching Protocols") && answer.includes("state.update"), 15_000);

    const took = await stop(10_000);
    expect(server!.exitCode).toBe(0);
    expect(took).toBeGreaterThan(2_500); // it was the limit that ended it, so this page did hold the server
  }, 120_000);
});
