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

  it("keeps the project's text when the file has only that, and fields forge-ui does not know", async () => {
    put(STATE, JSON.stringify({ constitution: OWN.constitution, ours: { a: 1 } }));
    await start();
    expect(JSON.parse(read(STATE))).toEqual({ ...OWN, ours: { a: 1 } });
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

describe("the runtime file", () => {
  it("keeps its log when governance.json is missing", async () => {
    await start();
    await manager.appendSentinelLog({ ...entry, message: "before" });
    fs.rmSync(p(STATE));
    expect((await start()).found).toBe("part");
    await manager.appendSentinelLog(entry);
    expect(messages()).toEqual(["before", "new entry"]);
    expect(fs.existsSync(p(STATE))).toBe(true);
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
  const text = JSON.stringify({ ...OWN, hasOwnProperty: "ours", toString: "ours too" }).replace("{", '{"__proto__":{"a":1},');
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

it("a project with neither file still gets a new state", async () => {
  const { state, found } = await start();
  expect(found).toBe("none");
  expect(JSON.parse(read(STATE)).constitution).toEqual(state.constitution);
  expect((await manager.loadOrCreateState()).found).toBe("whole");
});
