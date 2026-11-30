// @vitest-environment node
/**
 * GHSA-c6cm-5wpm-gx44 round 4: the maintenance modules, the legacy StateManager and first-run
 * init write only inside the project folder. A symlinked folder, a symlinked file or a hard link
 * planted in the project must leave everything outside it untouched.
 *
 * Each case uses real temp folders: the project, and an "outside" folder that stands for
 * anything else on the machine.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03 round 4, PRM-NXTG-20261130-13.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { ContainedPathError } from "../../services/contained-fs";
import { HealthMonitor } from "../../maintenance/health-monitor";
import { LearningDatabase, SkillUpdateRecord } from "../../maintenance/learning-database";
import { UpdateApplier } from "../../maintenance/update-applier";
import { StateManager } from "../../state";
import { copyIfNotExists, ensureDir } from "../../core/init-first-run";

const SENTINEL = "outside-content-must-stay\n";

let projectDir: string;
let outsideDir: string;
let outsideFile: string;

beforeEach(() => {
  projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "forge-maint-proj-")));
  outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "forge-maint-out-")));
  outsideFile = path.join(outsideDir, "victim.txt");
  fs.writeFileSync(outsideFile, SENTINEL, "utf-8");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

const p = (...parts: string[]) => path.join(projectDir, ...parts);
const outsideEntries = () => fs.readdirSync(outsideDir).sort();
const DAY_AGO_S = Date.now() / 1000 - 3 * 24 * 60 * 60;

describe("HealthMonitor stale-session cleanup", () => {
  function monitorFor(): HealthMonitor {
    return new HealthMonitor({ projectRoot: projectDir, forgeDir: p(".forge"), maxSessionAge: 1 });
  }

  async function staleSessionsAction(monitor: HealthMonitor) {
    const results = await monitor.check();
    const sessions = results.find((r) => r.category === "stale_sessions");
    return sessions?.actions.find((a) => a.description === "Clean up stale sessions");
  }

  it("does not delete through a symlinked .forge/sessions folder", async () => {
    fs.mkdirSync(p(".forge"));
    fs.symlinkSync(outsideDir, p(".forge/sessions"));
    fs.utimesSync(outsideFile, DAY_AGO_S, DAY_AGO_S);

    const action = await staleSessionsAction(monitorFor());
    expect(action).toBeDefined();
    const error = await action!.handler!().then(() => null, (e: unknown) => e);

    expect(error).toBeInstanceOf(ContainedPathError);
    expect((error as ContainedPathError).reason).toBe("symlink-folder");
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("still deletes a stale session in a real sessions folder", async () => {
    fs.mkdirSync(p(".forge/sessions/old-session"), { recursive: true });
    fs.writeFileSync(p(".forge/sessions/old-session/log"), "x");
    fs.utimesSync(p(".forge/sessions/old-session"), DAY_AGO_S, DAY_AGO_S);

    const action = await staleSessionsAction(monitorFor());
    await action!.handler!();

    expect(fs.existsSync(p(".forge/sessions/old-session"))).toBe(false);
  });
});

describe("LearningDatabase", () => {
  it("does not write through a symlinked .forge folder", async () => {
    fs.symlinkSync(outsideDir, p(".forge"));
    const db = new LearningDatabase(p(".forge/maintenance.db"), projectDir);

    await expect(db.initialize()).rejects.toBeInstanceOf(ContainedPathError);
    expect(outsideEntries()).toEqual(["victim.txt"]);
  });

  it("does not overwrite a hard-linked database file", async () => {
    fs.mkdirSync(p(".forge"));
    fs.linkSync(outsideFile, p(".forge/maintenance.db"));
    const db = new LearningDatabase(p(".forge/maintenance.db"), projectDir);

    const error = await db.initialize().then(() => null, (e: unknown) => e);

    expect(error).toBeInstanceOf(ContainedPathError);
    expect((error as ContainedPathError).reason).toBe("hard-link");
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("refuses a database path outside the project", () => {
    const db = new LearningDatabase(path.join(outsideDir, "maintenance.db"), projectDir);
    return expect(db.initialize()).rejects.toMatchObject({ reason: "outside-project" });
  });
});

describe("UpdateApplier", () => {
  function fakeDatabase() {
    const db = {
      getPendingUpdates: vi.fn().mockResolvedValue([]),
      markUpdateApplied: vi.fn().mockResolvedValue(undefined),
      markUpdateRolledBack: vi.fn().mockResolvedValue(undefined),
    };
    return db;
  }

  function update(skillFile: string): SkillUpdateRecord {
    return {
      id: "update-1",
      skillFile,
      changeType: "append",
      content: "- learned",
      reason: "test",
      confidence: 0.9,
      status: "pending",
      createdAt: new Date(),
    };
  }

  it("does not write a skill file through a symlinked folder", async () => {
    fs.symlinkSync(outsideDir, p("skills"));
    const db = fakeDatabase();
    const applier = new UpdateApplier(db as unknown as LearningDatabase, 0.7, p(".forge/backups"), projectDir);

    await expect(applier.applyUpdate(update(p("skills/victim.txt")))).rejects.toBeInstanceOf(ContainedPathError);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
    expect(db.markUpdateApplied).not.toHaveBeenCalled();
  });

  it("does not write a backup through a symlinked backup folder", async () => {
    fs.symlinkSync(outsideDir, p(".forge"));
    fs.writeFileSync(p("skill.md"), "# Skill\n");
    const applier = new UpdateApplier(fakeDatabase() as unknown as LearningDatabase, 0.7, p(".forge/backups"), projectDir);

    await expect(applier.applyUpdate(update(p("skill.md")))).rejects.toBeInstanceOf(ContainedPathError);
    expect(outsideEntries()).toEqual(["victim.txt"]);
    expect(fs.readFileSync(p("skill.md"), "utf-8")).toBe("# Skill\n");
  });

  it("applies an update to a real skill file inside the project", async () => {
    fs.writeFileSync(p("skill.md"), "# Skill\n");
    const db = fakeDatabase();
    const applier = new UpdateApplier(db as unknown as LearningDatabase, 0.7, p(".forge/backups"), projectDir);

    await applier.applyUpdate(update(p("skill.md")));

    expect(fs.readFileSync(p("skill.md"), "utf-8")).toBe("# Skill\n\n\n- learned");
    expect(fs.readdirSync(p(".forge/backups"))).toHaveLength(1);
    expect(db.markUpdateApplied).toHaveBeenCalledWith("update-1");
  });
});

describe("StateManager (src/state.ts)", () => {
  it("does not write state through a symlinked .claude folder", async () => {
    fs.symlinkSync(outsideDir, p(".claude"));

    await expect(new StateManager().initialize(projectDir)).rejects.toBeInstanceOf(ContainedPathError);
    expect(outsideEntries()).toEqual(["victim.txt"]);
  });

  it("does not replace a symlinked state.json", async () => {
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(outsideFile, p(".claude/state.json"));

    await expect(new StateManager().initialize(projectDir)).rejects.toBeInstanceOf(ContainedPathError);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("creates the initial state in a real project", async () => {
    const manager = new StateManager();
    await manager.initialize(projectDir);

    const state = JSON.parse(fs.readFileSync(p(".claude/state.json"), "utf-8"));
    expect(state.status).toBe("ready");
  });
});

describe("first-run init", () => {
  beforeEach(() => {
    // init-first-run treats the working folder as the project.
    vi.spyOn(process, "cwd").mockReturnValue(projectDir);
  });

  it("ensureDir does not create a folder through a symlinked .claude", async () => {
    fs.symlinkSync(outsideDir, p(".claude"));

    await ensureDir(p(".claude/memory"));

    expect(outsideEntries()).toEqual(["victim.txt"]);
  });

  it("copyIfNotExists does not copy a template through a symlinked .claude", async () => {
    fs.writeFileSync(p("VISION.template.md"), "# Vision\n");
    fs.symlinkSync(outsideDir, p(".claude"));

    await expect(copyIfNotExists(p("VISION.template.md"), p(".claude/VISION.md"))).rejects.toBeInstanceOf(
      ContainedPathError,
    );
    expect(outsideEntries()).toEqual(["victim.txt"]);
  });

  it("copyIfNotExists copies a template inside a real project", async () => {
    fs.writeFileSync(p("VISION.template.md"), "# Vision\n");

    await expect(copyIfNotExists(p("VISION.template.md"), p(".claude/VISION.md"))).resolves.toBe(true);
    expect(fs.readFileSync(p(".claude/VISION.md"), "utf-8")).toBe("# Vision\n");
  });
});
