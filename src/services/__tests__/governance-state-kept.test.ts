/**
 * What a project has in its governance files is never lost: a fresh clone, a file that cannot be
 * read, a missing half (#153).
 *
 * NEXUS: GoPMO 1.18.7.7.10.
 *
 * @vitest-environment node
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { replaceInside } from "../contained-fs";
import { GovernanceStateManager } from "../governance-state-manager";
import { StatusService } from "../status-service";
import type { SentinelEntry } from "../../types/governance.types";

const STATE = ".claude/governance.json";
const RUNTIME = ".forge/governance-runtime.json";
const OWN = {
  version: 1,
  constitution: { directive: "Our own directive", vision: ["Our own vision"], status: "PLANNING", confidence: 40 },
  workstreams: [],
};
const entry = { type: "INFO", severity: "low", source: "test", message: "new entry" } as Omit<SentinelEntry, "id" | "timestamp">;

let dir: string;
let manager: GovernanceStateManager;
const p = (file: string) => path.join(dir, file);
const read = (file: string) => fs.readFileSync(p(file), "utf-8");
const put = (file: string, text: string | Buffer) => {
  fs.mkdirSync(path.dirname(p(file)), { recursive: true });
  fs.writeFileSync(p(file), text);
};
/** What the server does with the state when it starts. */
const start = async () => {
  const loaded = await manager.loadOrCreateState();
  await manager.writeState(loaded.state);
  return loaded;
};
const messages = () => (JSON.parse(read(RUNTIME)) as { sentinelLog: { message: string }[] }).sentinelLog.map((e) => e.message);
const kept = () => fs.readdirSync(p(".forge")).filter((name) => name.includes(".unreadable-"));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "governance-kept-"));
  manager = new GovernanceStateManager(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a fresh clone: governance.json and no .forge folder", () => {
  it.each([
    ["as forge-ui writes it", JSON.stringify(OWN, null, 2) + "\n"],
    ["with another layout and key order", `{"workstreams":[],"constitution":${JSON.stringify(OWN.constitution)},   "version":1}`],
  ])("keeps the file byte for byte, %s", async (_name, text) => {
    put(STATE, text);
    const { state, found } = await start();
    expect(found).toBe("part");
    expect(state.constitution).toEqual(OWN.constitution);
    expect(read(STATE)).toBe(text);

    await manager.appendSentinelLog(entry);
    expect(read(STATE)).toBe(text);
    expect(messages()).toEqual(["new entry"]);
    expect((await manager.readState()).constitution.directive).toBe("Our own directive");
  });

  it("keeps the file when the first thing that happens is a log entry", async () => {
    const text = JSON.stringify(OWN);
    put(STATE, text);
    await manager.appendSentinelLog(entry);
    expect(read(STATE)).toBe(text);
  });

  it("adds nothing to a file that has only the project's text and fields forge-ui does not know", async () => {
    const text = JSON.stringify({ constitution: OWN.constitution, ours: { a: 1 } });
    put(STATE, text);
    await start();
    await manager.appendSentinelLog(entry);
    expect(read(STATE)).toBe(text);
    expect((await manager.readState()).workstreams).toEqual([]);
  });

  it("keeps unrelated JSON it finds there", async () => {
    put(STATE, JSON.stringify({ random: "stuff" }));
    await start();
    expect(JSON.parse(read(STATE))).toMatchObject({ random: "stuff" });
  });
});

describe("a governance.json that cannot be read whole is never written over", () => {
  it.each([
    ["merge conflict", "<<<<<<< HEAD\n" + JSON.stringify(OWN) + "\n=======\n{}\n>>>>>>> other\n"],
    ["cut off", JSON.stringify(OWN).slice(0, -5)],
    ["a list", "[1, 2]"],
    ["a field of the wrong type", JSON.stringify({ ...OWN, workstreams: { mine: true } })],
    ["bytes that are not UTF-8 in valid JSON", Buffer.concat([Buffer.from('{"constitution":{"directive":"'), Buffer.from([0xff]), Buffer.from('"}}')])],
  ])("%s", async (_name, content) => {
    put(STATE, content);
    const before = fs.readFileSync(p(STATE));
    await start();
    await manager.appendSentinelLog(entry);
    expect(fs.readFileSync(p(STATE)).equals(before)).toBe(true);
    // The log still works, and no backup of the stand-in state is made.
    expect(messages()).toEqual(["new entry"]);
    expect(fs.existsSync(p(".claude/governance/backups"))).toBe(false);
  });

  it("keeps the fields it does not know that the runtime file holds", async () => {
    put(STATE, JSON.stringify({ ...OWN, workstreams: "bad" }));
    put(RUNTIME, JSON.stringify({ workstreams: [], localReview: "keep" }));
    await start();
    await manager.appendSentinelLog(entry);
    expect(JSON.parse(read(RUNTIME))).toMatchObject({ localReview: "keep" });
    expect(kept()).toEqual([]);
  });

  it("keeps the repaired file's own value of a field that the runtime file held meanwhile", async () => {
    put(STATE, "<<<<<<< HEAD");
    put(RUNTIME, JSON.stringify({ localReview: "draft", constitution: { directive: "older" }, onlyHere: 1 }));
    await manager.appendSentinelLog(entry);
    put(STATE, JSON.stringify({ ...OWN, localReview: "approved" }));
    await manager.appendSentinelLog(entry);
    expect(JSON.parse(read(STATE))).toEqual({ ...OWN, localReview: "approved", onlyHere: 1 });
    expect((await manager.readState()).constitution.directive).toBe("Our own directive");
    expect(messages()).toHaveLength(2);
  });

  it("does not read bytes that are not UTF-8 as other text", async () => {
    put(STATE, Buffer.concat([Buffer.from('{"constitution":{"directive":"'), Buffer.from([0xff]), Buffer.from('"}}')]));
    await expect(manager.readState()).rejects.toThrow(/not valid/);
  });

  it("uses the parts that can be read", async () => {
    put(STATE, JSON.stringify({ ...OWN, workstreams: "?" }));
    expect((await start()).state.constitution.directive).toBe("Our own directive");
  });

  it("says which file it is, and saves again once it is repaired", async () => {
    put(STATE, "{ broken");
    await start();
    await expect(manager.readState()).rejects.toThrow(/\.claude\/governance\.json is not valid JSON/);
    put(STATE, JSON.stringify(OWN));
    const { state, found } = await start();
    expect(found).toBe("whole");
    state.constitution.confidence = 41;
    await manager.writeState(state);
    expect(JSON.parse(read(STATE)).constitution.confidence).toBe(41);
  });

  it.runIf(process.getuid?.() !== 0 && process.platform !== "win32")("writes nothing when the file may not be read", async () => {
    put(STATE, JSON.stringify(OWN));
    fs.chmodSync(p(STATE), 0o000);
    await expect(start()).rejects.toThrow(/EACCES/);
    await expect(manager.writeState(manager.createInitialState())).rejects.toThrow(/EACCES/);
    fs.chmodSync(p(STATE), 0o644);
    expect(read(STATE)).toBe(JSON.stringify(OWN));
    expect(fs.existsSync(p(RUNTIME))).toBe(false);
  });
});

describe("workstreams: a list forge-ui made up never replaces the project's own", () => {
  const LIST = [{ id: "w1", name: "Ship it", progress: 0 }, { id: "w2", name: "Docs", progress: 0 }];
  const FULL = JSON.stringify({ ...OWN, workstreams: LIST }, null, 2);
  const CONFLICT = "<<<<<<< HEAD\n{}\n";
  const tracked = () => (JSON.parse(read(STATE)) as { workstreams: unknown[] }).workstreams;
  const editRuntime = (change: (runtime: Record<string, unknown>) => void) => {
    const runtime = JSON.parse(read(RUNTIME)) as Record<string, unknown>;
    change(runtime);
    put(RUNTIME, JSON.stringify(runtime));
  };
  /** What sync_governance_workstreams in .claude/hooks/lib.sh does to a file without a list. */
  const hook = () => editRuntime((r) => { r.workstreams ??= []; });
  const restart = async () => { manager = new GovernanceStateManager(dir); await start(); };
  const log = () => manager.appendSentinelLog(entry);

  describe.each([
    ["a log entry", log],
    ["a restart", restart],
    ["the hook and a log entry", async () => { hook(); await log(); }],
  ])("then %s", (_then, next) => {
    it("A, B: a merge conflict at the first start, repaired", async () => {
      put(STATE, CONFLICT);
      await start();
      await log();
      put(STATE, FULL);
      await next();
      expect(read(STATE)).toBe(FULL);
      expect((await manager.readState()).workstreams).toEqual(LIST);
    });

    it("G: governance.json missing at the start, back from git", async () => {
      await start();
      await log();
      put(STATE, FULL);
      await next();
      expect(read(STATE)).toBe(FULL);
    });

    it("H: workstreams of the wrong type, repaired", async () => {
      put(STATE, JSON.stringify({ ...OWN, workstreams: "?" }));
      await start();
      await log();
      put(STATE, FULL);
      await next();
      expect(read(STATE)).toBe(FULL);
    });

    it("the empty list of an older version's runtime file", async () => {
      put(STATE, FULL);
      put(RUNTIME, JSON.stringify({ workstreams: [], sentinelLog: [], timestamp: "t", metadata: { sessionId: "s" } }));
      await next();
      expect(read(STATE)).toBe(FULL);
    });

    it("workstreams that come with a pull into a running project", async () => {
      put(STATE, JSON.stringify(OWN));
      await start();
      put(STATE, FULL);
      await next();
      expect(read(STATE)).toBe(FULL);
      const more = JSON.stringify({ ...OWN, workstreams: [...LIST, { id: "w3" }] });
      put(STATE, more);
      await next();
      expect(read(STATE)).toBe(more);
    });

    it("stays empty when the hook or a person emptied the runtime list", async () => {
      put(STATE, FULL);
      await start();
      editRuntime((r) => { r.workstreams = []; });
      await next();
      expect(tracked()).toEqual([]);
      await next();
      expect(tracked()).toEqual([]);
    });

    it("stays empty when a person emptied governance.json", async () => {
      put(STATE, FULL);
      await start();
      const emptied = JSON.stringify(OWN);
      put(STATE, emptied);
      await next();
      await next();
      expect(read(STATE)).toBe(emptied);
      expect((await manager.readState()).workstreams).toEqual([]);
    });

    it("keeps the hook's progress, also over a conflict that is repaired to the same text", async () => {
      put(STATE, FULL);
      await start();
      editRuntime((r) => { r.workstreams = LIST.map((w) => ({ ...w, progress: 50 })); });
      put(STATE, CONFLICT);
      await next();
      put(STATE, FULL);
      await next();
      expect(tracked()).toEqual(LIST.map((w) => ({ ...w, progress: 50 })));
    });
  });

  describe.each([["a log entry", log], ["a restart", restart]])("both copies changed since they were last in step, then %s (1.18.7.7.14)", (_then, next) => {
    const TASKS = [{ id: "t1", name: "Build", status: "completed" }];
    const BOTH = [{ id: "w1", name: "Ship it", progress: 0, tasks: TASKS }, { id: "w2", name: "Docs", progress: 0 }];
    const file = (workstreams: unknown[]) => JSON.stringify({ ...OWN, workstreams }, null, 2);
    const progressed = [{ ...BOTH[0], progress: 100 }, BOTH[1]];
    const setRuntime = (workstreams: unknown[]) => editRuntime((r) => { r.workstreams = workstreams; });
    /** The list after `next`, which every place that holds it agrees on, also one write later. */
    const settled = async () => {
      await next();
      const list = tracked();
      expect((await manager.readState()).workstreams).toEqual(list);
      expect((JSON.parse(read(RUNTIME)) as { workstreams: unknown }).workstreams).toEqual(list);
      const text = read(STATE);
      await next();
      expect(read(STATE)).toBe(text);
      return list;
    };
    beforeEach(async () => { put(STATE, file(BOTH)); await start(); });

    it("keeps a pulled workstream and the hook's progress", async () => {
      setRuntime(progressed);
      put(STATE, file([...BOTH, { id: "w3", name: "Pulled" }]));
      expect(await settled()).toEqual([...progressed, { id: "w3", name: "Pulled" }]);
    });

    it("keeps a workstream added on each side", async () => {
      setRuntime([...BOTH, { id: "mine" }]);
      put(STATE, file([{ id: "theirs" }, ...BOTH]));
      expect(await settled()).toEqual([{ id: "theirs" }, ...BOTH, { id: "mine" }]);
    });

    it("keeps a task and a name that the pull brought into a workstream with progress", async () => {
      setRuntime(progressed);
      const more = [...TASKS, { id: "t2", name: "Test", status: "pending" }];
      put(STATE, file([{ ...BOTH[0], name: "Ship it soon", tasks: more }, BOTH[1]]));
      expect(await settled()).toEqual([{ id: "w1", name: "Ship it soon", progress: 100, tasks: more }, BOTH[1]]);
    });

    it("keeps the tasks of both sides in one workstream", async () => {
      const [done, pulled, mine] = [{ ...TASKS[0], status: "failed" }, { id: "t2", name: "Test" }, { id: "t3", name: "Mine" }];
      setRuntime([{ ...BOTH[0], tasks: [done, mine] }, BOTH[1]]);
      put(STATE, file([{ ...BOTH[0], tasks: [...TASKS, pulled] }, BOTH[1]]));
      expect(await settled()).toEqual([{ ...BOTH[0], tasks: [done, pulled, mine] }, BOTH[1]]);
    });

    it("does not bring back what a pull removed, also when it came with a merge conflict", async () => {
      setRuntime(progressed);
      put(STATE, CONFLICT);
      await next();
      put(STATE, file([BOTH[0], { id: "w3" }]));
      expect(await settled()).toEqual([progressed[0], { id: "w3" }]);
    });

    it("keeps the whole pulled list when the one here is empty", async () => {
      setRuntime([]);
      put(STATE, file([...BOTH, { id: "w3" }]));
      expect(await settled()).toEqual([...BOTH, { id: "w3" }]);
    });

    it("does not bring back what one side removed and the other left alone", async () => {
      setRuntime(progressed);
      put(STATE, file([BOTH[0]]));
      expect(await settled()).toEqual([progressed[0]]);
      setRuntime([{ id: "new" }]);
      put(STATE, file([{ ...progressed[0] }, { id: "w3" }]));
      expect(await settled()).toEqual([{ id: "w3" }, { id: "new" }]);
    });

    it("keeps a workstream that one side removed and the other changed", async () => {
      setRuntime(progressed);
      put(STATE, file([BOTH[1], { id: "w3" }]));
      expect(await settled()).toEqual([BOTH[1], { id: "w3" }, progressed[0]]);
    });

    it("keeps forge-ui's own value when both sides changed the same field", async () => {
      setRuntime(progressed);
      put(STATE, file([{ ...BOTH[0], progress: 30 }, BOTH[1]]));
      expect(await settled()).toEqual(progressed);
    });

    it("keeps entries without an id, and all of those that share one", async () => {
      setRuntime([...BOTH, { name: "no id, mine" }, { id: "twice", n: 1 }, { id: "twice", n: 2 }]);
      put(STATE, file([...BOTH, { name: "no id, theirs" }, "text"]));
      expect(await settled()).toEqual([...BOTH, { name: "no id, theirs" }, "text", { name: "no id, mine" }, { id: "twice", n: 1 }, { id: "twice", n: 2 }]);
    });

    it("does not mix up entries that share an id, or a number with a text", async () => {
      const [first, second] = [{ id: "same", name: "First", progress: 0 }, { id: "same", name: "Second", progress: 0 }];
      put(STATE, file([first, second]));
      setRuntime([first, second]);
      await next();
      setRuntime([{ ...first, progress: 70 }, second, { id: 7, by: "here" }]);
      put(STATE, file([second, { id: "7", by: "pull" }]));
      expect(await settled()).toEqual([second, { id: "7", by: "pull" }, { ...first, progress: 70 }, { id: 7, by: "here" }]);
    });

    it("tells an empty value from none", async () => {
      setRuntime([{ ...BOTH[0], owner: null }, BOTH[1]]);
      put(STATE, file([{ ...BOTH[0], owner: "them" }, BOTH[1]]));
      expect(await settled()).toEqual([{ ...BOTH[0], owner: null }, BOTH[1]]);
    });

    it.each([
      ["readState", async () => manager.readState()],
      ["the server's start", async () => (await manager.loadOrCreateState()).state],
    ])("a state that %s read before both changed does not undo them, but its own change counts", async (_name, readIt) => {
      const early = await readIt();
      setRuntime(progressed);
      put(STATE, file([...BOTH, { id: "w3" }]));
      await manager.writeState(early);
      expect(await settled()).toEqual([...progressed, { id: "w3" }]);

      const mine = await readIt();
      put(STATE, file([...progressed, { id: "w3" }, { id: "w4" }]));
      mine.workstreams = [...mine.workstreams.slice(1), { id: "mine" } as unknown as (typeof mine.workstreams)[0]];
      await manager.writeState(mine);
      expect(await settled()).toEqual([BOTH[1], { id: "w3" }, { id: "w4" }, { id: "mine" }]);

      const edited = await readIt();
      edited.workstreams[0].progress = 5;
      await manager.writeState(edited);
      expect(await settled()).toEqual([{ ...BOTH[1], progress: 5 }, { id: "w3" }, { id: "w4" }, { id: "mine" }]);
    });

    it("loses nothing with the runtime file of v3.5.18, which has no shared copy, or one that does not fit", async () => {
      for (const shared of [undefined, [{ id: "w3" }], "?"]) {
        put(STATE, file(BOTH));
        await start();
        editRuntime((r) => { r.workstreams = progressed; (r.metadata as Record<string, unknown>).sharedWorkstreams = shared; });
        put(STATE, file([...BOTH, { id: "w3" }]));
        expect(await settled()).toEqual([...progressed, { id: "w3" }]);
      }
    });

    it("keeps both through a merge conflict that is repaired later", async () => {
      setRuntime(progressed);
      put(STATE, CONFLICT);
      await next();
      put(STATE, file([...BOTH, { id: "w3" }]));
      expect(await settled()).toEqual([...progressed, { id: "w3" }]);
    });

    it("saves a new order that the caller chose", async () => {
      const state = await manager.readState();
      state.workstreams.reverse();
      await manager.writeState(state);
      expect(await settled()).toEqual([BOTH[1], BOTH[0]]);
    });

    it("the checksum still matches for a plan too long to keep a second time", async () => {
      put(STATE, file([{ ...BOTH[0], note: "x".repeat(1_100_000) }, BOTH[1]]));
      await next();
      expect((JSON.parse(read(RUNTIME)) as { metadata: object }).metadata).not.toHaveProperty("sharedWorkstreams");
      expect(await manager.validateStateIntegrity()).toEqual({ valid: true });
    });

    it("keeps the order of the fields in a file of another product", async () => {
      put(STATE, JSON.stringify({ project: { name: "p" }, workstreams: BOTH, version: "3.0.0" }));
      setRuntime(progressed);
      await next();
      expect(Object.keys(JSON.parse(read(STATE)) as object).filter((key) => key !== "constitution")).toEqual(["project", "workstreams", "version"]);
    });

    it("never writes the shared copy to governance.json", async () => {
      setRuntime(progressed);
      put(STATE, file([...BOTH, { id: "w3" }]));
      await next();
      expect(Object.keys(JSON.parse(read(STATE)) as object)).toEqual(["version", "constitution", "workstreams"]);
      expect(await manager.validateStateIntegrity()).toEqual({ valid: true });
    });
  });

  it.runIf(process.platform !== "win32")("keeps the hook's progress when governance.json is a link, which is not written", async () => {
    put("elsewhere.json", FULL);
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(p("elsewhere.json"), p(STATE));
    await start();
    editRuntime((r) => { r.workstreams = LIST.map((w) => ({ ...w, progress: 50 })); });
    for (const message of ["one", "two"]) {
      await expect(manager.appendSentinelLog({ ...entry, message })).rejects.toThrow(/regular/);
    }
    expect((await manager.readState()).workstreams).toEqual(LIST.map((w) => ({ ...w, progress: 50 })));
    expect(messages()).toEqual(["one", "two"]);
    expect(read("elsewhere.json")).toBe(FULL);
  });

  it("the checksum still matches", async () => {
    put(STATE, FULL);
    await start();
    expect(await manager.validateStateIntegrity()).toEqual({ valid: true });
  });
});

describe("the runtime file", () => {
  it("keeps its log when governance.json is missing", async () => {
    put(STATE, JSON.stringify(OWN));
    await start();
    await manager.appendSentinelLog({ ...entry, message: "before" });
    fs.rmSync(p(STATE));
    expect((await start()).found).toBe("part");
    await manager.appendSentinelLog(entry);
    expect(messages()).toEqual(["before", "new entry"]);
    expect(fs.existsSync(p(STATE))).toBe(false);
  });

  it.each([
    ["not JSON", Buffer.concat([Buffer.from('{"sentinelLog": [{"message": "lost?"}'), Buffer.from([0xff, 0x00])])],
    ["valid JSON with bytes that are not UTF-8", Buffer.concat([Buffer.from('{"metadata":{"sessionId":"'), Buffer.from([0xff]), Buffer.from('"}}')])],
    ["a log that is not a list", Buffer.from(JSON.stringify({ sentinelLog: { a: "lost?" } }))],
  ])("is kept beside the new one, byte for byte, when it is %s", async (_name, content) => {
    const text = JSON.stringify(OWN);
    put(STATE, text);
    put(RUNTIME, content);
    await start();
    expect(kept()).toHaveLength(1);
    expect(fs.readFileSync(p(`.forge/${kept()[0]}`)).equals(content)).toBe(true);
    expect(read(STATE)).toBe(text);

    await manager.appendSentinelLog(entry);
    expect(messages()).toEqual(["new entry"]);
    expect(kept()).toHaveLength(1);
  });
});

it("keeps the good entries of a log that also holds a bad one, and the file itself", async () => {
  put(STATE, JSON.stringify(OWN));
  const good = { ...entry, id: "g", timestamp: Date.now(), message: "good" };
  put(RUNTIME, JSON.stringify({ sentinelLog: [null, good, "x"] }));
  await start();
  await manager.appendSentinelLog(entry);
  expect(messages()).toEqual(["good", "new entry"]);
  expect(kept()).toHaveLength(1);
});

it("files set aside at the same moment do not replace each other", async () => {
  put(RUNTIME, "first");
  // The clock stands still, so only the name's random part can tell them apart.
  vi.useFakeTimers({ now: new Date(), toFake: ["Date"] });
  try {
    const names = await Promise.all(["second", "third"].map((text) => replaceInside(dir, RUNTIME, text, { maxBytes: 100, keepOld: true })));
    expect(names.map((name) => read(name!))).toEqual(["first", "second"]);
    expect(read(RUNTIME)).toBe("third");
  } finally {
    vi.useRealTimers();
  }
  expect(kept().map((name) => read(`.forge/${name}`)).sort()).toEqual(["first", "second"]);
  for (const name of kept()) expect(name).toMatch(/-[0-9a-f]{12}$/);
});

it("keeps a field named like something every object has", async () => {
  const text = `{"__proto__":{"a":1},"hasOwnProperty":"ours","toString":"ours too",${JSON.stringify(OWN).slice(1)}`;
  put(STATE, text);
  const { state } = await start();
  expect(Object.entries(state)).toContainEqual(["hasOwnProperty", "ours"]);
  expect(Object.entries(state)).toContainEqual(["toString", "ours too"]);
  expect(read(STATE)).toBe(text);

  state.constitution.confidence = 41;
  await manager.writeState(state);
  expect(read(STATE)).toMatch(/"__proto__": \{\s*"a": 1/);
  expect(read(STATE)).toContain('"confidence": 41');
});

it("a file that is to be set aside stays in place when the new one cannot be written", async () => {
  put(RUNTIME, "{ broken");
  await expect(replaceInside(dir, RUNTIME, "x".repeat(200), { maxBytes: 100, keepOld: true })).rejects.toThrow(/over the/);
  fs.mkdirSync(p(`${RUNTIME}.tmp`)); // the new file cannot be staged
  await expect(start()).rejects.toThrow(/EISDIR/);
  expect(read(RUNTIME)).toBe("{ broken");
  expect(kept()).toEqual([]);
});

describe("a project with neither file", () => {
  const SAMPLE = {
    directive: "Build and ship NXTG-Forge — AI-powered development governance",
    vision: ["Multi-agent orchestration via MCP", "Real-time governance dashboard", "Quality gates that guide, not block"],
    status: "EXECUTION",
    confidence: 75,
  };

  it("works without a governance.json, and gets none for being looked at", async () => {
    const { state, found } = await start();
    expect(found).toBe("none");
    expect(state).toMatchObject({ constitution: {}, workstreams: [] });
    await manager.appendSentinelLog(entry);
    expect((await manager.readState()).constitution).toEqual({});
    expect(messages()).toEqual(["new entry"]);
    expect(fs.existsSync(p(".claude"))).toBe(false);
    expect(fs.readdirSync(p(".forge")).sort()).toEqual([".gitignore", "governance-runtime.json"]);
  });

  it("gets one with only what was given, once there is something to keep", async () => {
    await start();
    expect(await manager.setDirective("Sell shoes")).toBe(true);
    const written = JSON.parse(read(STATE)) as { constitution: Record<string, unknown> };
    expect(Object.keys(written)).toEqual(["version", "constitution", "workstreams"]);
    expect(written.constitution).toEqual({ directive: "Sell shoes", updatedBy: "dashboard", updatedAt: expect.any(String) });
    expect(await manager.setDirective("Something else")).toBe(false);
    expect(JSON.parse(read(STATE))).toEqual(written);
  });

  it("our old sample text stays until a person replaces it, then goes as a whole", async () => {
    const old = JSON.stringify({ version: 1, constitution: SAMPLE, workstreams: [] }, null, 2) + "\n";
    put(STATE, old);
    await start();
    await manager.appendSentinelLog(entry);
    expect(read(STATE)).toBe(old);
    expect(await manager.setDirective("Sell shoes")).toBe(true);
    // The whole object, not a search for "75" in the text: the milliseconds of updatedAt can hold a 75 too.
    expect(JSON.parse(read(STATE)).constitution).toEqual({ directive: "Sell shoes", updatedBy: "dashboard", updatedAt: expect.any(String) });
    expect(read(STATE)).not.toMatch(/NXTG|orchestration|EXECUTION/);
  });

  it("the numbers of our sample do not count for the health score, those of a person do", async () => {
    const governanceFactor = async (constitution: object) => {
      put(STATE, JSON.stringify({ ...OWN, constitution }));
      return (await new StatusService(dir).getLiveContext()).health.factors.find((f) => f.label === "Governance")?.value;
    };
    vi.stubEnv("FORGE_BIN", "/nonexistent/forge");
    vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
    expect(await governanceFactor(SAMPLE)).toBeUndefined();
    expect(await governanceFactor({})).toBeUndefined();
    expect(await governanceFactor({ ...SAMPLE, directive: "Sell shoes" })).toBeUndefined(); // the 75 is still ours
    expect(await governanceFactor({ ...SAMPLE, vision: ["Shoes for all"] })).toBe(15); // 75 % of 20
    // Up to v3.5.23 our own setup wrote 100, which nobody had measured (GoPMO 1.18.7.7.23).
    expect(await governanceFactor({ confidence: 100, updatedBy: "/frg-init wizard" })).toBeUndefined();
    expect(await governanceFactor({ confidence: 5 })).toBe(1);
    expect(await governanceFactor({ confidence: 250 })).toBeUndefined();
    vi.unstubAllEnvs();
  }, 30_000);

  it("does not touch a constitution with one word changed, or one of another product", async () => {
    put(STATE, JSON.stringify({ ...OWN, constitution: { ...SAMPLE, confidence: 80 } }));
    expect(await manager.setDirective("Sell shoes")).toBe(false);
    put(STATE, JSON.stringify({ version: "1.0.0", constitution: { principles: ["p"], constraints: [] } }));
    expect(await manager.setDirective("Sell shoes")).toBe(true);
    expect(JSON.parse(read(STATE))).toMatchObject({ version: "1.0.0", constitution: { principles: ["p"], directive: "Sell shoes" } });
    put(STATE, "<<<<<<< HEAD");
    await expect(manager.setDirective("Sell shoes")).rejects.toThrow(/left as it is/);
    expect(read(STATE)).toBe("<<<<<<< HEAD");
  });

  it("leaves a .gitignore of somebody else alone", async () => {
    put(".forge/.gitignore", "worktrees/\n");
    await start();
    expect(read(".forge/.gitignore")).toBe("worktrees/\n");
  });
});
