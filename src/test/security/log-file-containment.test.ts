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

// os.homedir() ignores a worker thread's process.env.HOME, so a test sets the home here. The
// logger imports "os"; both specifiers get the same stand-in.
const { home, withHome } = vi.hoisted(() => {
  const home = { value: undefined as string | undefined };
  const withHome = async (importOriginal: () => Promise<typeof import("node:os")>) => {
    const actual = await importOriginal();
    return { ...actual, homedir: () => home.value ?? actual.homedir() };
  };
  return { home, withHome };
});
vi.mock("os", withHome);
vi.mock("node:os", withHome);

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

const SENTINEL = "# keep-intact\n";
const saved = { NODE_ENV: process.env.NODE_ENV, FORGE_LOG_DIR: process.env.FORGE_LOG_DIR };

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
  home.value = undefined;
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

  // NEXUS: GoPMO 1.18.7.7.18. npm start does not set the mode, so it writes no log file.
  it("writes no log file until somebody starts the server in production mode", async () => {
    process.env.FORGE_LOG_DIR = logDir;
    delete process.env.NODE_ENV;
    const { getLogger } = await import("../../utils/logger");
    getLogger("log-containment-test").error("not asked for");
    await new Promise((r) => setTimeout(r, 400));
    expect(fs.readdirSync(logDir)).toEqual([]);
    const { scripts } = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf-8"));
    expect(scripts.start).toBe("node dist/server/api-server.js");
  });

  it("writes the log files to FORGE_LOG_DIR", async () => {
    process.env.FORGE_LOG_DIR = logDir;
    await logInProduction("to-the-log-dir");
    expect(fs.readFileSync(path.join(logDir, "combined.log"), "utf-8")).toContain("to-the-log-dir");
    expect(fs.readFileSync(path.join(logDir, "error.log"), "utf-8")).toContain("to-the-log-dir");
    expect(fs.existsSync(path.join(projectDir, "logs"))).toBe(false);
  });

  it("defaults to ~/.forge/logs and ignores a relative FORGE_LOG_DIR", async () => {
    home.value = logDir;
    const { logDirectory } = await import("../../utils/logger");
    delete process.env.FORGE_LOG_DIR;
    expect(logDirectory()).toBe(path.join(logDir, ".forge", "logs"));
    process.env.FORGE_LOG_DIR = "logs";
    expect(logDirectory()).toBe(path.join(logDir, ".forge", "logs"));
  });

  it("creates the log files readable by their owner only", async () => {
    process.env.FORGE_LOG_DIR = logDir;
    await logInProduction("private");
    for (const name of ["combined.log", "error.log"]) {
      expect(fs.statSync(path.join(logDir, name)).mode & 0o777, name).toBe(0o600);
    }
  });

  it("writes no log file when the home folder is relative or empty", async () => {
    delete process.env.FORGE_LOG_DIR;
    home.value = path.relative(process.cwd(), outsideDir);
    await logInProduction("relative-home");
    expect(fs.readdirSync(outsideDir)).toEqual(["target"]);
    const { logDirectory } = await import("../../utils/logger");
    expect(logDirectory()).toBeNull();
    home.value = "";
    expect(logDirectory()).toBeNull();
  });
});
