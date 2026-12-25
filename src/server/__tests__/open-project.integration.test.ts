// @vitest-environment node
/**
 * The real server, started in one project while another one is opened: the setup and the compliance
 * report work in the open one, and a server that was killed comes back whole in its own folder.
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
const REPO_ROOT = path.resolve(__dirname, "../../..");
const SECRET = "x".repeat(64);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "forge-open-project-")));
const [A, B, HOME] = ["a", "b", "home"].map((name) => path.join(dir, name));
let child: ChildProcess;
let port: number;

async function start() {
  port = await new Promise<number>((ok) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => ok(free));
    });
  });
  child = spawn(path.join(REPO_ROOT, "node_modules/.bin/tsx"), [path.join(REPO_ROOT, "src/server/api-server.ts")], {
    cwd: A,
    // A home with ~/.claude, so that no agent workers start. FORGE_BIN: never the forge of this machine.
    env: { PATH: process.env.PATH, HOME, TMPDIR: dir, PORT: String(port), FORGE_UI_SECRET: SECRET, FORGE_BIN: "/nonexistent/forge", NODE_ENV: "test" },
    stdio: "ignore",
    detached: true,
  });
  for (const until = Date.now() + 45_000; Date.now() < until; ) {
    // The list answers last: it is read after the server listens.
    const list = await call("GET", "/runspaces").catch(() => null);
    if (list?.success && fs.existsSync(path.join(A, ".forge/governance-runtime.json"))) return;
    await new Promise((next) => setTimeout(next, 200));
  }
  throw new Error("The server did not start");
}
const kill = async () => {
  const gone = new Promise((done) => child.once("exit", done));
  process.kill(-child.pid!, "SIGKILL");
  await gone;
};
async function call(method: string, at: string, body?: object) {
  const answer = await fetch(`http://127.0.0.1:${port}/api${at}`, {
    method,
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return (await answer.json()) as { success?: boolean; data?: Record<string, unknown>; techStack?: { projectName: string } };
}

beforeAll(async () => {
  fs.mkdirSync(path.join(HOME, ".claude"), { recursive: true });
  for (const [folder, name] of [[A, "a"], [B, "b"]]) {
    fs.mkdirSync(path.join(folder, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    fs.writeFileSync(path.join(folder, ".claude/VISION.md"), `## Mission\nMission of ${name}\n`);
  }
  await start();
}, 60_000);
afterAll(async () => {
  await kill();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

it("sets up and reports on the open project, and starts again in its own after a crash", async () => {
  const id = (await call("POST", "/runspaces", { name: "b", path: B })).data?.id;
  expect((await call("POST", `/runspaces/${String(id)}/switch`)).success).toBe(true);

  expect((await call("POST", "/forge/init", { directive: "Words for b", claudeMdOption: "generate" })).success).toBe(true);
  expect([A, B].map((folder) => fs.existsSync(path.join(folder, "CLAUDE.md")))).toEqual([false, true]);
  expect((await call("GET", "/compliance/report")).techStack?.projectName).toBe("b");
  expect((await call("GET", "/vision")).data?.mission).toBe("Mission of b");

  await kill();
  await start();
  expect((await call("GET", "/runspaces")).data).toMatchObject({ activeRunspaceId: null, openFolder: A });
  expect((await call("GET", "/vision")).data?.mission).toBe("Mission of a");
}, 90_000);
