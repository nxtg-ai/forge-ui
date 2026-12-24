// @vitest-environment node
/**
 * Opening a project and looking around does not change it: git status stays clean, and nothing about
 * forge-ui is written into it. Real server, real git. NEXUS: GoPMO 1.18.7.7.22.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";

vi.unmock("fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

const REPO_ROOT = path.resolve(__dirname, "../../..");
const SECRET = "s".repeat(64);
let base: string;
let dir: string;
let server: ChildProcess | undefined;
let port: number;

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, encoding: "utf-8", env: { PATH: process.env.PATH, HOME: base } });
const api = async (url: string, init: RequestInit = {}) => {
  const response = await fetch(`http://127.0.0.1:${port}/api${url}`, { ...init, headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" } });
  return (await response.json()) as { success: boolean; data: Record<string, unknown> | null };
};

async function open(): Promise<void> {
  port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(free));
    });
  });
  let log = "";
  server = spawn(path.join(REPO_ROOT, "node_modules/.bin/tsx"), [path.join(REPO_ROOT, "src/server/api-server.ts")], {
    cwd: dir,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: base, TMPDIR: os.tmpdir(), PORT: String(port), FORGE_UI_SECRET: SECRET, FORGE_BIN: "/nonexistent/forge", CLAUDE_CODE: "1" },
  });
  server.stdout?.on("data", (d) => (log += String(d)));
  server.stderr?.on("data", (d) => (log += String(d)));
  await vi.waitFor(() => expect(log).toContain("All services initialized successfully"), { timeout: 60_000, interval: 200 });
}
async function close(): Promise<void> {
  if (!server?.pid || server.exitCode !== null) return;
  const gone = new Promise((resolve) => server!.once("exit", resolve));
  process.kill(-server.pid, "SIGTERM");
  await gone;
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "forge-no-trace-"));
  dir = path.join(base, "project");
  fs.mkdirSync(dir);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "start");
});
afterEach(async () => {
  await close();
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

it("an empty project stays as it was, until the person writes something", async () => {
  await open();
  expect(await api("/vision")).toMatchObject({ success: true, data: null });
  expect((await api("/governance/state")).data).toMatchObject({ constitution: {}, workstreams: [] });
  for (const url of ["/vision/history", "/state", "/forge/status", "/feedback", "/governance/blockers", "/governance/live-context"]) await api(url);
  await api("/governance/sentinel", { method: "POST", body: JSON.stringify({ type: "INFO", severity: "low", source: "test", message: "m" }) });
  await close();
  expect(git("status", "--porcelain", "-uall")).toBe("");
  const written = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => !f.startsWith(".git" + path.sep) && fs.statSync(path.join(dir, f)).isFile());
  expect(written).toContain(path.join(".forge", "governance-runtime.json"));
  for (const file of written) expect(fs.readFileSync(path.join(dir, file), "utf-8"), file).not.toMatch(/NXTG|Chief of Staff|amazing software/);

  // A file of the person's own in a folder that forge-ui uses too is not hidden from them.
  fs.writeFileSync(path.join(dir, ".claude/state/orders.json"), "{}");
  await open();
  expect((await api("/vision", { method: "PUT", body: JSON.stringify({ mission: "Sell shoes" }) })).data).toMatchObject({ mission: "Sell shoes", strategicGoals: [], isSample: false });
  await close();
  expect(git("status", "--porcelain", "-uall").trim().split("\n")).toEqual(["?? .claude/VISION.md", "?? .claude/state/orders.json", "?? .claude/vision-events.json"]);
}, 150_000);
