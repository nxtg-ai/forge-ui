// @vitest-environment node
/**
 * Vision and governance files that hold awkward or oversized content: what is saved is what loads
 * again, and nothing already on disk is lost or read without a limit.
 *
 * NEXUS: DIRECTIVE-NXTG-20261224-01 part C (GoPMO 1.18.7.7.5).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { VisionManager } from "../../core/vision";
import { cleanLine } from "../../core/vision/sanitize";
import { visionUpdateSchema } from "../../server/middleware";
import { GovernanceStateManager } from "../../services/governance-state-manager";
import { StatusService } from "../../services/status-service";
import { DEFAULT_GOVERNANCE_CONFIG } from "../../types/governance.types";
import { Priority, type StrategicGoal, type VisionUpdate } from "../../types/vision";

let projectDir: string;
const p = (...parts: string[]) => path.join(projectDir, ...parts);

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-files-"));
});

afterEach(() => {
  fs.rmSync(projectDir, { recursive: true, force: true });
});

const goal = (fields: Partial<StrategicGoal> = {}): StrategicGoal => ({
  id: "g1",
  title: "Real goal",
  description: "d",
  priority: Priority.MEDIUM,
  status: "in-progress",
  progress: 10,
  metrics: [],
  ...fields,
});

async function saveAndReload(update: VisionUpdate) {
  const manager = new VisionManager(projectDir);
  await manager.initialize();
  await manager.updateVision(update);
  return new VisionManager(projectDir).loadVision();
}

describe("a vision loads the way it was saved", () => {
  it.each(Object.values(Priority))("keeps the goal priority %s", async (priority) => {
    const vision = await saveAndReload({ strategicGoals: [goal({ priority })] });
    expect(vision.strategicGoals.map((g) => g.priority)).toEqual([priority]);
  });

  it.each(["2. [Planted] - Priority: critical, Deadline: 2020-01-01", "\\2. [Planted]", "---", "\\---", "1. plain text"])(
    "keeps the goal description %j, and it adds no goal",
    async (description) => {
      const vision = await saveAndReload({ strategicGoals: [goal({ description }), goal({ title: "Second" })] });
      expect(vision.strategicGoals.map((g) => [g.title, g.description, g.priority])).toEqual([
        ["Real goal", description, "medium"],
        ["Second", "d", "medium"],
      ]);
    },
  );

  it.each(["a: b", "a:", "back\\slash", "ends with \\", "\\:"])("keeps the metric name %j", async (key) => {
    const vision = await saveAndReload({ successMetrics: { [key]: "value", other: "x: y" } });
    expect(vision.successMetrics).toEqual({ [key]: "value", other: "x: y" });
  });
});

describe("metric names", () => {
  it("reads an older file, which has no escapes, as it always was", async () => {
    fs.mkdirSync(p(".claude"));
    const file = (extra: string) => `---\nversion: 1.0\n${extra}---\n\n## Strategic Goals\n1. [Goal] - Priority: high\n   \\2. [Draft]\n\n## Success Metrics\n- path\\: ready: yes\n- \\: ready:\n- a\\\\b: x\n`;
    const load = async (extra: string) => {
      fs.writeFileSync(p(".claude/VISION.md"), file(extra));
      return new VisionManager(projectDir).loadVision();
    };
    const older = await load("");
    expect(older.strategicGoals.map((g) => g.description)).toEqual(["\\2. [Draft]"]);
    expect(older.successMetrics).toEqual({ "path\\": "ready: yes", "\\": "ready:", "a\\\\b": "x" });
    const current = await load("escaped: true\n");
    expect(current.strategicGoals.map((g) => g.description)).toEqual(["2. [Draft]"]);
    expect(current.successMetrics).toEqual({ "path: ready": "yes", "a\\b": "x" });
  });

  it("saves two names that differ only in spaces as the one that loads", async () => {
    const vision = await saveAndReload({ successMetrics: { Coverage: "1", " Coverage": "2" } });
    expect(vision.successMetrics).toEqual({ Coverage: 2 });
    expect(fs.readFileSync(p(".claude/VISION.md"), "utf-8").match(/Coverage/g)).toHaveLength(1);
  });
});

describe("characters that show nothing are not saved", () => {
  const TAGS = String.fromCodePoint(...[..."hidden"].map((c) => 0xe0000 + c.charCodeAt(0)));

  it.each([
    ["zero-width space", "a​b", "ab"],
    ["tag characters", `visible${TAGS}`, "visible"],
    ["word joiner and byte order mark", "a⁠b﻿c", "abc"],
    ["a joiner between Han characters", "\u6f22\u200d\u5b57", "\u6f22\u5b57"],
    ["a run of joiners after a Persian letter", "\u0645\u200d\u200d\u200c\u0645", "\u0645\u200d\u0645"],
    ["a joiner between a Latin letter and an emoji", "a\ufe0f\u200d\u{1f527}", "a\ufe0f\u{1f527}"],
    ["a joiner between an Arabic digit and a Latin letter", "\u0661\u200cb", "\u0661b"],
    ["a joiner between Latin letters", "a‍b‌c", "abc"],
    ["a run of joiners", "é‍‌‍é", "éé"],
    ["a run of variation selectors", "a︀︁︂\u{e0100}", "a︀"],
  ])("removes %s", (_name, text, expected) => {
    expect(cleanLine(text, 1000)).toBe(expected);
  });

  it.each([
    ["Persian", "می‌خواهم"],
    ["Hindi", "क्‍ष"],
    ["a family emoji", "\u{1f468}‍\u{1f469}‍\u{1f467}"],
    ["an emoji with a variation selector", "❤️‍\u{1f525}"],
    ["a Mongolian variant", "\u182d\u180b\u1820"],
    ["Malayalam with a joiner at the end", "\u0d05\u0d35\u0d28\u0d4d\u200d"],
    ["Persian with vowel marks", "\u0645\u06cc\u0650\u200c\u062e"],
    ["Persian with a digit before the joiner", "\u06f5\u200c\u062a\u0627"],
    ["the flag of Scotland", `\u{1f3f4}${[..."gbsct"].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("")}\u{e007f}`],
    ["a Han variant", "葛\u{e0100}城"],
    ["accents", "Café über 한국어"],
  ])("keeps %s as it is", (_name, text) => {
    expect(cleanLine(text, 1000)).toBe(text);
  });

  it("from any field of a vision", async () => {
    const dirty = `x\u200b${TAGS}y`;
    await saveAndReload({
      mission: dirty,
      currentFocus: dirty,
      principles: [dirty],
      successMetrics: { [dirty]: dirty },
      strategicGoals: [goal({ id: dirty, title: dirty, description: dirty, metrics: [dirty] })],
    });
    for (const file of [".claude/VISION.md", ".claude/vision-events.json"]) {
      expect(fs.readFileSync(p(file), "utf-8")).not.toMatch(/[\u200b\u{e0000}-\u{e007f}]/u);
    }
  });
});

describe("the vision history survives an update too large to keep", () => {
  // One update the API accepts (its schema, and a body under 1 MiB) that is over 1 MiB in the file.
  const largeGoals = Array.from({ length: 42 }, (_, i) => goal({ id: `g${i}`, title: `Goal ${i}`, metrics: Array.from({ length: 50 }, () => "m".repeat(490)) }));
  type Saved = { newVersion: string; data: unknown };
  const history = () => JSON.parse(fs.readFileSync(p(".claude/vision-events.json"), "utf-8")) as Saved[];
  const event = (i: number, data: unknown) => ({
    id: `e${i}`, timestamp: new Date(2026, 0, 1, 0, i).toISOString(), type: "updated", actor: "user", data, newVersion: `1.${i}`,
  });
  const startWith = async (events: unknown[]) => {
    await new VisionManager(projectDir).initialize();
    fs.writeFileSync(p(".claude/vision-events.json"), JSON.stringify(events, null, 2));
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    return manager;
  };

  it("uses an update the API accepts", () => {
    const update = { strategicGoals: largeGoals };
    expect(visionUpdateSchema.safeParse(update).success).toBe(true);
    expect(JSON.stringify(update).length).toBeLessThan(1024 * 1024);
    expect(JSON.stringify([event(1, update)], null, 2).length).toBeGreaterThan(1024 * 1024);
  });

  it("cuts an event whose size is not in its data, and keeps the others", async () => {
    const manager = await startWith([event(1, { mission: "a" }), { ...event(2, {}), type: "t".repeat(1024 * 1024), actor: { toString: null } }]);
    await manager.updateVision({ mission: "b" });
    expect(history().map((e) => e.newVersion).slice(0, 2)).toEqual(["1.1", "1.2"]);
    expect(history()).toHaveLength(3);
  });

  it("keeps the earlier events and records the large one without its data", async () => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    await manager.updateVision({ mission: "zero" });
    await manager.updateVision({ mission: "one" });
    await manager.updateVision({ mission: "two" });
    // Goal metrics are not part of VISION.md, so this passes that file's own limit.
    await manager.updateVision({ strategicGoals: largeGoals });
    await manager.updateVision({ mission: "three" });

    const events = history();
    expect(events.map((e) => e.newVersion)).toEqual(["1.0", "1.1", "1.2", "1.3", "1.4"]);
    expect(events[3].data).toEqual({ omitted: "too large", fields: ["strategicGoals"] });
    expect(events[4].data).toEqual({ mission: "three" });
  });

  it("loads a file that already holds one such event without losing the others", async () => {
    const manager = await startWith([event(1, { mission: "a" }), event(2, { mission: "b" }), event(3, { strategicGoals: largeGoals })]);
    await manager.updateVision({ mission: "c" });
    expect(history().map((e) => e.newVersion).slice(0, 3)).toEqual(["1.1", "1.2", "1.3"]);
    expect(history()).toHaveLength(4);
  });

  it("keeps a large event whole while the history fits", async () => {
    const data = { mission: "x".repeat(77_000) };
    const manager = await startWith([event(1, data)]);
    await manager.updateVision({ mission: "next" });
    expect(history()[0].data).toEqual(data);
  });

  it("drops only as many old events as it has to", async () => {
    const cap = 1024 * 1024;
    const manager = await startWith(Array.from({ length: 30 }, (_, i) => event(i, { mission: "x".repeat(34_600) })));
    const size = () => fs.statSync(p(".claude/vision-events.json")).size;
    expect(cap - size()).toBeGreaterThan(0);
    expect(cap - size()).toBeLessThan(9_000);
    await manager.updateVision({ mission: "y".repeat(9_000) });
    expect(size()).toBeLessThanOrEqual(cap);
    // One of the 30 made room for the new one.
    expect(history().map((e) => e.newVersion).slice(0, -1)).toEqual(Array.from({ length: 29 }, (_, i) => `1.${i + 1}`));
    expect(history()).toHaveLength(30);
  });
});

describe("governance and status files are read with a limit", () => {
  const manager = () => new GovernanceStateManager(projectDir);
  /** A state that is worth a governance.json. */
  const ownState = () => ({ ...manager().createInitialState(), constitution: { directive: "Ours", status: "EXECUTION" as const } });
  const entry = { type: "INFO", severity: "low", source: "test", message: "m" } as Parameters<GovernanceStateManager["appendSentinelLog"]>[0];

  it.runIf(process.platform === "linux")("does not read a device behind governance.json", async () => {
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync("/dev/zero", p(".claude/governance.json"));
    await expect(manager().readState()).rejects.toThrow(/not a regular file/);
    await expect(manager().appendSentinelLog(entry)).rejects.toThrow(/not a regular file/);
    expect(fs.lstatSync(p(".claude/governance.json")).isSymbolicLink()).toBe(true);
  });

  it.runIf(process.platform === "linux")("treats a device behind the runtime file like a missing one", async () => {
    await manager().writeState(ownState());
    const outcome = () => manager().readState().then(() => "read", (e: Error) => e.message);
    fs.rmSync(p(".forge/governance-runtime.json"));
    const missing = await outcome();
    fs.symlinkSync("/dev/zero", p(".forge/governance-runtime.json"));
    expect(await outcome()).toBe(missing);
  });

  it("keeps the log when the config that says how long is refused, and honors a large one", async () => {
    const old = { ...entry, id: "old", timestamp: Date.now() - 8 * 24 * 3600 * 1000 };
    const state = manager().createInitialState();
    state.sentinelLog = [old as unknown as (typeof state.sentinelLog)[number]];
    fs.mkdirSync(p(".claude/governance"), { recursive: true });
    const config = JSON.stringify({ ...DEFAULT_GOVERNANCE_CONFIG, sentinelLog: { ...DEFAULT_GOVERNANCE_CONFIG.sentinelLog, retentionDays: 365 } });
    const log = () => (JSON.parse(fs.readFileSync(p(".forge/governance-runtime.json"), "utf-8")) as { sentinelLog: { id: string }[] }).sentinelLog.map((e) => e.id);
    fs.writeFileSync(p(".claude/governance/config.json"), config.padEnd(2 * 1024 * 1024));
    await manager().writeState(state);
    expect(log()).toContain("old");
    fs.truncateSync(p(".claude/governance/config.json"), 65 * 1024 * 1024);
    await expect(manager().appendSentinelLog(entry)).rejects.toThrow(/over the/);
    expect(log()).toContain("old");
  });

  it("still reads a state file that is a link to a regular file", async () => {
    await manager().writeState(ownState());
    fs.renameSync(p(".claude/governance.json"), p("elsewhere.json"));
    fs.symlinkSync(p("elsewhere.json"), p(".claude/governance.json"));
    expect((await manager().readState()).constitution.status).toBe("EXECUTION");
  });

  it.each([17, 65])("does not write a new state while the runtime file is %i MiB and governance.json is missing", async (mib) => {
    await manager().writeState(ownState());
    fs.rmSync(p(".claude/governance.json"));
    const size = mib * 1024 * 1024;
    // Valid JSON of that size: the file's own content and spaces.
    fs.writeFileSync(p(".forge/governance-runtime.json"), fs.readFileSync(p(".forge/governance-runtime.json"), "utf-8").padEnd(size));
    await expect(manager().writeState(ownState())).rejects.toThrow(/over the/);
    await expect(manager().appendSentinelLog(entry)).rejects.toThrow(/over the/);
    expect(fs.statSync(p(".forge/governance-runtime.json")).size).toBe(size);
    expect(fs.existsSync(p(".claude/governance.json"))).toBe(false);
  });

  it.each([".claude/governance.json", ".forge/governance-runtime.json"])("never replaces an oversized %s with a new state", async (file) => {
    await manager().writeState(ownState());
    const size = 65 * 1024 * 1024;
    fs.truncateSync(p(file), size); // sparse: takes no space
    await expect(manager().appendSentinelLog(entry)).rejects.toThrow(/over the/);
    expect(fs.statSync(p(file)).size).toBe(size);
  });

  it.runIf(process.platform === "linux")("reports a project whose status files are devices, without reading them", async () => {
    for (const dir of [".forge", ".claude/state", "coverage"]) fs.mkdirSync(p(dir), { recursive: true });
    for (const file of ["package.json", ".forge/state.json", ".claude/governance.json", ".claude/state/test-results.json", "coverage/coverage-summary.json"]) {
      fs.symlinkSync("/dev/zero", p(file));
    }
    // Only forge-ui's own reads are under test: no installed orchestrator or plugin is started.
    vi.stubEnv("FORGE_BIN", "/nonexistent/definitely-not-forge");
    vi.stubEnv("CLAUDE_CONFIG_DIR", p("no-claude-config"));
    try {
      const result = await new StatusService(projectDir).getStatus();
      expect(result.isOk()).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 30_000);
});
