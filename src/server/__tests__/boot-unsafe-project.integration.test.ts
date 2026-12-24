// @vitest-environment node
/**
 * The API server boots, and writes nothing outside the project, when the project it starts in
 * has a symlinked .claude folder or an oversized vision events file (GHSA-c6cm-5wpm-gx44 round 3,
 * R1 and R2). The server's project root is its working directory, and boot writes governance and
 * vision state there.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03 (forge-pm seat 2, NEXUS 9363c86), PRM-NXTG-20261130-13.
 */
import { describe, it, expect, vi } from "vitest";
import { spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
import { emptyVision, visionToMarkdown } from "../../core/vision/serializer";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const SERVER_ENTRY = path.join(REPO_ROOT, "src/server/api-server.ts");
const TSX = path.join(REPO_ROOT, "node_modules/.bin/tsx");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

/** Start the server in projectDir; resolve with whether it answered within the time limit and its exit code if it died. */
async function boot(projectDir: string): Promise<{ answered: boolean; exitCode: number | null; log: string }> {
  const port = await freePort();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "forge-boot-secret-"));
  // A fresh HOME with no ~/.claude: the server then starts its agent worker pool, whose workers
  // create .claude/agent-workers/<id> in the project. With a real ~/.claude it would detect Claude
  // Code, skip the pool, and never reach that write.
  const home = path.join(work, "home");
  fs.mkdirSync(home);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    PORT: String(port),
    FORGE_UI_SECRET_FILE: path.join(work, "ui-secret"),
    NODE_ENV: "test",
    // Force a worker-pool backend so the pool runs on every machine. Each worker creates its folder
    // before launching the CLI, so this needs no codex install.
    FORGE_BACKEND: "codex",
  };
  delete env.CLAUDE_CODE;
  delete env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;
  delete env.FORGE_UI_SECRET;
  delete env.FORGE_UI_HOST;
  const child = spawn(TSX, [SERVER_ENTRY], { cwd: projectDir, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = "";
  child.stdout?.on("data", (d) => (log += d.toString()));
  child.stderr?.on("data", (d) => (log += d.toString()));
  let exitCode: number | null = null;
  let exited = false;
  child.on("exit", (code) => {
    exited = true;
    exitCode = code;
  });

  let answered = false;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && !exited) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/auth/session`)).status === 401) {
        // Startup finishes after the first answer; give it time to reach the writes that used to crash it.
        await new Promise((r) => setTimeout(r, 4_000));
        answered = !exited;
        break;
      }
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const stop = (signal: NodeJS.Signals) => {
    if (!child.pid || exited) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  // Wait for the server to exit before removing its HOME: it may still be writing ~/.forge, and
  // removing a folder that is being written fails with ENOTEMPTY.
  stop("SIGTERM");
  for (const until = Date.now() + 10_000; !exited && Date.now() < until; ) await new Promise((r) => setTimeout(r, 100));
  stop("SIGKILL");
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  return { answered, exitCode, log };
}

describe.sequential("server boot in a project it cannot write safely (GHSA-c6cm-5wpm-gx44 R1, R2)", () => {
  it("boots with a symlinked .claude folder and data/feedback.json, and writes nothing outside the project", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-boot-proj-"));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-boot-out-"));
    fs.writeFileSync(path.join(outsideDir, "target"), "keep\n");
    fs.symlinkSync(outsideDir, path.join(projectDir, ".claude"));
    fs.mkdirSync(path.join(projectDir, "data"));
    fs.symlinkSync(path.join(outsideDir, "feedback-created-at-boot"), path.join(projectDir, "data/feedback.json"));
    try {
      const r = await boot(projectDir);
      expect(r.answered, `exit ${r.exitCode}\n${r.log.slice(-2000)}`).toBe(true);
      // The worker pool ran, so the agent-worker folder write was reached and refused.
      expect(r.log).toMatch(/Failed to spawn worker/);
      expect(fs.readdirSync(outsideDir)).toEqual(["target"]);
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("boots with a vision events file over 1 MiB and keeps its history", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-boot-proj-"));
    fs.mkdirSync(path.join(projectDir, ".claude"));
    fs.writeFileSync(path.join(projectDir, ".claude/VISION.md"), visionToMarkdown({ ...emptyVision(), mission: "Ours" }));
    const events = Array.from({ length: 300 }, (_, i) => ({
      id: `e${i}`,
      timestamp: new Date(2026, 0, 1, 0, i).toISOString(),
      type: "updated",
      actor: "user",
      data: { mission: "m".repeat(5_000) },
      newVersion: `1.${i}`,
    }));
    fs.writeFileSync(path.join(projectDir, ".claude/vision-events.json"), JSON.stringify(events));
    try {
      const r = await boot(projectDir);
      expect(r.answered, `exit ${r.exitCode}\n${r.log.slice(-2000)}`).toBe(true);
      const kept = JSON.parse(fs.readFileSync(path.join(projectDir, ".claude/vision-events.json"), "utf-8"));
      expect(kept.length).toBeGreaterThan(100);
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  }, 60_000);
});
