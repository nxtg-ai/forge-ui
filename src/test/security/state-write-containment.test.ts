// @vitest-environment node
/**
 * GHSA-c6cm-5wpm-gx44 round 3 (forge-pm seat 2, NEXUS 9363c86):
 * - R1: GovernanceStateManager writes its state, runtime, temp and backup files only inside the
 *   project. writeState runs at every boot, so these paths are reached without an init.
 * - R2: a vision events file over the cap loads its newest events instead of failing, and a file
 *   that cannot be loaded is never overwritten with a shorter history.
 * - R3: a goal title containing "]" survives a save and reload.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03, PRM-NXTG-20261130-13.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { GovernanceStateManager } from "../../services/governance-state-manager";
import { VisionManager } from "../../core/vision";
import { Priority } from "../../types/vision";
import { StateManager } from "../../core/state";
import { CheckpointManager } from "../../core/checkpoint-manager";

const SENTINEL = "# keep-intact\nexport SAFE=1\n";

let projectDir: string;
let outsideDir: string;
let outsideFile: string;

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-state-proj-"));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-state-out-"));
  outsideFile = path.join(outsideDir, "target");
  fs.writeFileSync(outsideFile, SENTINEL, "utf-8");
});

afterEach(() => {
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

const p = (...parts: string[]) => path.join(projectDir, ...parts);
const outsideEntries = () => fs.readdirSync(outsideDir).sort();

async function writeInitialState(): Promise<GovernanceStateManager> {
  const manager = new GovernanceStateManager(projectDir);
  await manager.writeState({ ...manager.createInitialState(), constitution: { directive: "Ours" } });
  return manager;
}

describe("R1: governance state writes stay inside the project", () => {
  it("does not write through a symlinked .claude/governance.json.tmp", async () => {
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(outsideFile, p(".claude/governance.json.tmp"));
    await writeInitialState().catch(() => undefined);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("does not write through a symlinked .forge/governance-runtime.json.tmp", async () => {
    fs.mkdirSync(p(".forge"));
    fs.symlinkSync(outsideFile, p(".forge/governance-runtime.json.tmp"));
    await writeInitialState().catch(() => undefined);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("writes the state as a regular file after replacing a planted temp symlink", async () => {
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(outsideFile, p(".claude/governance.json.tmp"));
    await writeInitialState();
    expect(fs.lstatSync(p(".claude/governance.json")).isFile()).toBe(true);
    expect(fs.existsSync(p(".claude/governance.json.tmp"))).toBe(false);
  });

  it("writes nothing through a symlinked .claude folder", async () => {
    fs.symlinkSync(outsideDir, p(".claude"));
    await expect(writeInitialState()).rejects.toThrow();
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("writes nothing through a symlinked .forge folder", async () => {
    fs.symlinkSync(outsideDir, p(".forge"));
    await expect(writeInitialState()).rejects.toThrow();
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("writes no backup through a symlinked backups folder", async () => {
    fs.mkdirSync(p(".claude/governance"), { recursive: true });
    fs.symlinkSync(outsideDir, p(".claude/governance/backups"));
    await writeInitialState();
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("deletes no file through a symlinked backups folder when rotating backups", async () => {
    fs.mkdirSync(p(".claude/governance"), { recursive: true });
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(outsideDir, `state-2026-01-${String(i).padStart(2, "0")}.json`), "{}");
    fs.symlinkSync(outsideDir, p(".claude/governance/backups"));
    await writeInitialState();
    expect(outsideEntries()).toHaveLength(31);
  });

  it("rotating backups deletes nothing through a symlinked backups folder", async () => {
    fs.mkdirSync(p(".claude/governance"), { recursive: true });
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(outsideDir, `state-2026-01-${String(i).padStart(2, "0")}.json`), "{}");
    fs.symlinkSync(outsideDir, p(".claude/governance/backups"));
    const manager = new GovernanceStateManager(projectDir);
    await (manager as unknown as { rotateBackups(): Promise<void> }).rotateBackups();
    expect(outsideEntries()).toHaveLength(31);
  });

  it.each([
    [".forge", "refused"],
    // The entry goes to .forge. governance.json has nothing to say, so .claude is not written at all.
    [".claude", "written"],
  ])("an appended sentinel entry never lands outside the project, with a symlinked %s", async (folder, outcome) => {
    fs.symlinkSync(outsideDir, p(folder));
    const manager = new GovernanceStateManager(projectDir);
    const append = manager.appendSentinelLog({ type: "INFO", severity: "low", source: "test", message: "hello" } as Parameters<
      GovernanceStateManager["appendSentinelLog"]
    >[0]);
    expect(await append.then(() => "written", () => "refused")).toBe(outcome);
    expect(outsideEntries()).toEqual(["target"]);
  });
});

describe("same class, found by the boot test: StateManager and CheckpointManager stay inside the project", () => {
  async function initState(): Promise<StateManager> {
    const manager = new StateManager(projectDir);
    try {
      await manager.initialize();
    } finally {
      manager.stopAutoSave();
    }
    return manager;
  }
  const settle = () => new Promise((r) => setTimeout(r, 200));

  it("creates no state or checkpoint folder through a symlinked .claude or .forge", async () => {
    fs.symlinkSync(outsideDir, p(".claude"));
    fs.symlinkSync(outsideDir, p(".forge"));
    await initState().catch(() => undefined);
    await settle();
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("does not write state through a symlinked .claude/state/current.json", async () => {
    fs.mkdirSync(p(".claude/state"), { recursive: true });
    fs.symlinkSync(outsideFile, p(".claude/state/current.json"));
    await initState().catch(() => undefined);
    await settle();
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("does not rewrite a hardlinked .claude/state/current.json", async () => {
    fs.mkdirSync(p(".claude/state"), { recursive: true });
    fs.linkSync(outsideFile, p(".claude/state/current.json"));
    await initState().catch(() => undefined);
    await settle();
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("does not append state events through a symlinked .claude/state/events.jsonl", async () => {
    fs.mkdirSync(p(".claude/state"), { recursive: true });
    fs.symlinkSync(outsideFile, p(".claude/state/events.jsonl"));
    await initState().catch(() => undefined);
    await settle();
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("writes no checkpoint through a symlinked .forge/checkpoints folder", async () => {
    fs.mkdirSync(p(".forge"));
    fs.symlinkSync(outsideDir, p(".forge/checkpoints"));
    const checkpoints = new CheckpointManager(projectDir);
    const res = await checkpoints.saveCheckpoint("t1", {
      taskId: "t1",
      timestamp: new Date(),
      task: { id: "t1" } as never,
      executionState: { step: 0, totalSteps: 1, currentAction: "", artifacts: [], errors: [] },
    });
    expect(res.isErr()).toBe(true);
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("deletes no file through a symlinked .forge/checkpoints folder", async () => {
    fs.writeFileSync(path.join(outsideDir, "keep.json"), "{}");
    fs.mkdirSync(p(".forge"));
    fs.symlinkSync(outsideDir, p(".forge/checkpoints"));
    const checkpoints = new CheckpointManager(projectDir);
    await checkpoints.clearAllCheckpoints();
    await checkpoints.clearCheckpoint("keep");
    expect(outsideEntries()).toEqual(["keep.json", "target"]);
  });
});

describe("R2: an oversized vision events file is not a failure, and history is never cut", () => {
  function eventsJson(count: number, dataBytes: number): string {
    return JSON.stringify(
      Array.from({ length: count }, (_, i) => ({
        id: `e${i}`,
        timestamp: new Date(2026, 0, 1, 0, i).toISOString(),
        type: "updated",
        actor: "user",
        data: { mission: "m".repeat(dataBytes) },
        newVersion: `1.${i}`,
      })),
    );
  }

  it("loads the newest events from a file over 1 MiB instead of failing", async () => {
    await new VisionManager(projectDir).initialize();
    fs.writeFileSync(p(".claude/vision-events.json"), eventsJson(300, 5_000));
    expect(fs.statSync(p(".claude/vision-events.json")).size).toBeGreaterThan(1024 * 1024);

    const manager = new VisionManager(projectDir);
    await expect(manager.initialize()).resolves.toBeUndefined();
    const history = await manager.getVisionHistory();
    expect(history.length).toBeGreaterThan(100);
    expect(history.length).toBeLessThan(300);
    expect(Buffer.byteLength(JSON.stringify(history, null, 2))).toBeLessThanOrEqual(1024 * 1024);
    expect(history.at(-1)?.id).toBe("e299");

    await manager.updateVision({ mission: "after load" });
    const saved = JSON.parse(fs.readFileSync(p(".claude/vision-events.json"), "utf-8"));
    expect(saved.length).toBeGreaterThan(100);
    expect(fs.statSync(p(".claude/vision-events.json")).size).toBeLessThanOrEqual(1024 * 1024);
  }, 30_000);

  it("the first vision keeps the existing history", async () => {
    fs.mkdirSync(p(".claude"));
    fs.writeFileSync(p(".claude/vision-events.json"), eventsJson(5, 10));

    const manager = new VisionManager(projectDir);
    await manager.initialize();
    await manager.updateVision({ mission: "First" });
    const ids = (await manager.getVisionHistory()).map((e) => e.id);
    expect(ids.slice(0, 5)).toEqual(["e0", "e1", "e2", "e3", "e4"]);
    expect(ids).toHaveLength(6);
  });

  it("never overwrites an events file it could not load", async () => {
    await new VisionManager(projectDir).initialize();
    fs.writeFileSync(p(".claude/vision-events.json"), eventsJson(1, 17 * 1024 * 1024));
    const before = fs.statSync(p(".claude/vision-events.json")).size;

    const manager = new VisionManager(projectDir);
    await expect(manager.initialize()).rejects.toThrow();
    await manager.updateVision({ mission: "after a failed load" });
    expect(fs.statSync(p(".claude/vision-events.json")).size).toBe(before);
  }, 30_000);
});

describe("R3: goal titles survive a save and reload", () => {
  it.each(["x] Deadline: zzz", "a [b] c", "back\\slash", "ends with \\"])("keeps the title %j", async (title) => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    await manager.updateVision({
      strategicGoals: [
        { id: "g1", title, description: "d", priority: Priority.HIGH, status: "in-progress", progress: 5, metrics: [] },
      ],
    });
    const reloaded = await new VisionManager(projectDir).loadVision();
    expect(reloaded!.strategicGoals.map((g) => g.title)).toEqual([title]);
    expect(manager.getCurrentVision()!.strategicGoals[0].title).toBe(title);
  });
});
