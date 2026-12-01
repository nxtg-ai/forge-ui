// @vitest-environment node
/**
 * GHSA-mf79-4w78-hr8j (W1): in production mode the server's log files must not be written inside
 * the working folder. The working folder is the project, which may be someone else's repository,
 * and a `logs/` entry there could be a symlink to any file the user can write.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03 follow-up (forge-pm seat 4, NEXUS af95f4d), PRM-NXTG-20261130-16.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

const SENTINEL = "# keep-intact\n";
const saved = { NODE_ENV: process.env.NODE_ENV, FORGE_LOG_DIR: process.env.FORGE_LOG_DIR, HOME: process.env.HOME };

let projectDir: string;
let outsideDir: string;
let logDir: string;

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-log-proj-"));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-log-out-"));
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-log-dir-"));
  fs.writeFileSync(path.join(outsideDir, "target"), SENTINEL);
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const d of [projectDir, outsideDir, logDir]) fs.rmSync(d, { recursive: true, force: true });
});

/** Load the logger as a production server started in projectDir would, log one line, let it flush. */
async function logInProduction(line: string): Promise<void> {
  process.env.NODE_ENV = "production";
  vi.spyOn(process, "cwd").mockReturnValue(projectDir);
  const { getLogger } = await import("../../utils/logger");
  getLogger("log-containment-test").error(line);
  await new Promise((r) => setTimeout(r, 400));
}

describe("production log files stay out of the project (GHSA-mf79-4w78-hr8j)", () => {
  it("appends nothing through a symlinked logs/combined.log or logs/error.log in the project", async () => {
    process.env.FORGE_LOG_DIR = logDir;
    fs.mkdirSync(path.join(projectDir, "logs"));
    fs.symlinkSync(path.join(outsideDir, "target"), path.join(projectDir, "logs", "combined.log"));
    fs.symlinkSync(path.join(outsideDir, "target"), path.join(projectDir, "logs", "error.log"));
    await logInProduction("echo pwned");
    expect(fs.readFileSync(path.join(outsideDir, "target"), "utf-8")).toBe(SENTINEL);
  });

  it("writes nothing through a symlinked logs folder in the project", async () => {
    process.env.FORGE_LOG_DIR = logDir;
    fs.symlinkSync(outsideDir, path.join(projectDir, "logs"));
    await logInProduction("hello");
    expect(fs.readdirSync(outsideDir)).toEqual(["target"]);
  });

  it("writes the log files to FORGE_LOG_DIR", async () => {
    process.env.FORGE_LOG_DIR = logDir;
    await logInProduction("to-the-log-dir");
    expect(fs.readFileSync(path.join(logDir, "combined.log"), "utf-8")).toContain("to-the-log-dir");
    expect(fs.readFileSync(path.join(logDir, "error.log"), "utf-8")).toContain("to-the-log-dir");
    expect(fs.existsSync(path.join(projectDir, "logs"))).toBe(false);
  });

  it("defaults to ~/.forge/logs and ignores a relative FORGE_LOG_DIR", async () => {
    process.env.HOME = logDir;
    const { logDirectory } = await import("../../utils/logger");
    delete process.env.FORGE_LOG_DIR;
    expect(logDirectory()).toBe(path.join(os.homedir(), ".forge", "logs"));
    process.env.FORGE_LOG_DIR = "logs";
    expect(logDirectory()).toBe(path.join(os.homedir(), ".forge", "logs"));
    expect(logDirectory().startsWith(projectDir)).toBe(false);
  });
});
