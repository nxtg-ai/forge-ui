/**
 * Adding, opening, stopping and removing projects over the real routes, with the real vision,
 * governance and project list on a real disk: every part of the server is in the same project, and a
 * mission never lands in another one. NEXUS: GoPMO 1.18.7.7.23.
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import request from "supertest";

// The list of projects is in the home folder, which is read when the module loads.
const HOME = vi.hoisted(() => {
  const { mkdtempSync, realpathSync } = require("node:fs");
  return realpathSync(mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "forge-open-")));
});
vi.mock("os", async (original) => {
  const os = await original<typeof import("os")>();
  return { ...os, default: { ...os, homedir: () => HOME }, homedir: () => HOME };
});
vi.unmock("fs");

import { RunspaceManager } from "../../core/runspace-manager";
import { VisionManager } from "../../core/vision";
import { CanonicalVisionSchema } from "../../types/vision";
import { GovernanceStateManager } from "../../services/governance-state-manager";
import { SAMPLE_VISIONS } from "../../core/sample-texts";
import { visionFromSteps } from "../../components/project-vision";
import { writeLimiter } from "../middleware";
import { lastTurn } from "../open-project";
import type { RouteContext } from "../route-context";
import { createVisionRoutes } from "../routes/features/vision";
import { createGovernanceRoutes } from "../routes/governance";
import { createRunspaceRoutes } from "../routes/runspaces";

const A = path.join(HOME, "work/a");
const B = path.join(HOME, "work/b");
const REGISTRY = path.join(HOME, ".forge/projects.json");
const vision = (mission: string) =>
  `---\nversion: 1.0\ncreated: 2026-12-01T00:00:00.000Z\nupdated: 2026-12-01T00:00:00.000Z\n---\n\n## Mission\n${mission}\n`;
const missionIn = (folder: string) => /## Mission\n(.*)/.exec(fs.readFileSync(path.join(folder, ".claude/VISION.md"), "utf-8"))?.[1];

/** The server the way api-server.ts puts it together, started in folder A. */
async function startInA() {
  const runspaceManager = new RunspaceManager();
  const events: Array<[string, unknown]> = [];
  const ctx = {
    get projectRoot() {
      return runspaceManager.getActiveRunspace()?.path ?? A;
    },
    runspaceManager,
    visionSystem: new VisionManager(A),
    governanceStateManager: new GovernanceStateManager(A),
    broadcast: (type: string, payload: unknown) => void events.push([type, payload]),
  } as unknown as RouteContext;
  await ctx.visionSystem.initialize();
  await runspaceManager.initialize();
  await runspaceManager.openStartFolder(A);
  const app = express();
  app.use(express.json());
  app.use("/runspaces", createRunspaceRoutes(ctx));
  app.use("/vision", createVisionRoutes(ctx));
  app.use("/governance", createGovernanceRoutes(ctx));
  return {
    app,
    events,
    runspaceManager,
    governance: ctx.governanceStateManager,
    vision: ctx.visionSystem,
    add: async (name: string, folder: unknown) => (await request(app).post("/runspaces").send({ name, path: folder })).body,
    open: (id: string) => request(app).post(`/runspaces/${id}/switch`).expect(200),
    stop: (id: string) => request(app).post(`/runspaces/${id}/stop`).expect(200),
    remove: (id: string) => request(app).delete(`/runspaces/${id}`).expect(200),
    list: async () => (await request(app).get("/runspaces")).body.data,
    save: (body: object) => request(app).put("/vision").send(body),
    mission: async () => (await request(app).get("/vision")).body.data?.mission ?? null,
  };
}
let server: Awaited<ReturnType<typeof startInA>>;
let rounds: Promise<void> = Promise.resolve();
let over = false;

beforeEach(async () => {
  // The loops here save more often than the limit for a minute allows; the limit has tests of its own.
  vi.spyOn(writeLimiter, "check").mockReturnValue({ allowed: true, remaining: 1, resetTime: Date.now() });
  for (const [folder, mission] of [[A, "Mission of a"], [B, "Mission of b"]]) {
    fs.mkdirSync(path.join(folder, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(folder, ".claude/VISION.md"), vision(mission));
  }
  server = await startInA();
});
afterEach(async () => {
  // A test that ran into its time limit goes on. The next one uses the same folders, so wait for its last round.
  over = true;
  await rounds.catch(() => undefined);
  over = false;
  for (const name of fs.readdirSync(HOME)) fs.rmSync(path.join(HOME, name), { recursive: true, force: true });
});

describe("the project that is open", () => {
  it.each(["stop", "remove"] as const)("after %s of the open project, everything is back in the start folder", async (how) => {
    const id = (await server.add("b", B)).data.id;
    await server.open(id);
    expect(await server.mission()).toBe("Mission of b");
    server.events.length = 0;

    await server[how](id);
    expect(await server.list()).toMatchObject({ activeRunspaceId: null, openFolder: A });
    expect(await server.mission()).toBe("Mission of a");
    // The windows ask again on "runspace.activated", so the server has to have moved before it.
    const names = server.events.map(([type]) => type);
    expect(names).toContain("runspace.activated");
    expect(names.indexOf("vision.change")).toBeLessThan(names.indexOf("runspace.activated"));
    expect(server.events.find(([type]) => type === "vision.change")?.[1]).toMatchObject({ mission: "Mission of a" });

    await server.save({ mission: "New words" }).expect(200);
    expect([missionIn(A), missionIn(B)]).toEqual(["New words", "Mission of b"]);
  });

  it("stopping another project than the open one changes nothing", async () => {
    const b = (await server.add("b", B)).data.id;
    const a = (await server.add("a", A)).data.id;
    await server.open(b);
    await server.open(a);
    server.events.length = 0;
    await server.stop(b);
    expect((await server.list()).activeRunspaceId).toBe(a);
    expect(server.events.map(([type]) => type)).toEqual(["runspace.updated"]);
  });

  it("a server that was killed starts again in its own folder, not half in the last project", async () => {
    await server.open((await server.add("b", B)).data.id);
    expect(JSON.parse(fs.readFileSync(REGISTRY, "utf-8")).activeRunspaceId).not.toBeNull();

    server = await startInA();
    expect(await server.list()).toMatchObject({ activeRunspaceId: null, openFolder: A });
    await server.save({ mission: "New words" }).expect(200);
    expect([missionIn(A), missionIn(B)]).toEqual(["New words", "Mission of b"]);
  });

  it("shows the start folder as open when it is in the list", async () => {
    const a = (await server.add("a", A)).data.id;
    await server.open((await server.add("b", B)).data.id);
    server = await startInA();
    expect(await server.list()).toMatchObject({ activeRunspaceId: a, openFolder: A });
  });

  it("saves nothing when the text was written for a project that is no longer open", async () => {
    const b = (await server.add("b", B)).data.id;
    await server.add("a", A);
    await server.open(b);
    const refused = await server.save({ mission: "Words for a", forFolder: A }).expect(409);
    expect(refused.body).toMatchObject({ success: false, error: "Another project is open now, so nothing was saved." });
    expect([missionIn(A), missionIn(B)]).toEqual(["Mission of a", "Mission of b"]);
    await server.save({ mission: "Words for b", forFolder: B }).expect(200);
    expect([missionIn(A), missionIn(B)]).toEqual(["Mission of a", "Words for b"]);
    expect(fs.readFileSync(path.join(B, ".claude/VISION.md"), "utf-8")).not.toContain(B);
  });
});

/** Run `second` after a different number of steps of `first`, so that it meets it at every point. */
function atEveryPoint(run: (wait: () => Promise<void>, at: string) => Promise<void>) {
  rounds = (async () => {
    for (let ticks = 0; ticks < 40 && !over; ticks++) {
      await run(async () => {
        for (let i = 0; i < ticks; i++) await new Promise((next) => setImmediate(next));
      }, `after ${ticks} ticks`);
    }
  })();
  return rounds;
}

/** Stop the first call of a method until it is let go, and say when it got there. */
const hold = (target: object, method: string) => {
  let letGo = () => {};
  let arrived = () => {};
  const there = new Promise<void>((ok) => (arrived = ok));
  const held = new Promise<void>((ok) => (letGo = ok));
  const methods = target as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = methods[method];
  vi.spyOn(methods, method).mockImplementationOnce(async function (this: unknown, ...args) {
    arrived();
    await held;
    return real.apply(this, args);
  });
  return { there, letGo };
};
const aMoment = () => new Promise((next) => setTimeout(next, 150));

describe("several things at once", () => {
  it("a save for the project that is just being opened waits for it, and ends there", async () => {
    await server.open((await server.add("a", A)).data.id);
    const b = (await server.add("b", B)).data.id;
    // By now the list says that b is open, and the vision is still the one of a.
    const { there, letGo } = hold(server.runspaceManager, "saveRegistry");
    const switching = server.open(b).then(() => undefined);
    await there;
    const saving = server.save({ mission: "Words for b", forFolder: B }).then((answer) => answer.status);
    await aMoment();
    expect([missionIn(A), missionIn(B)]).toEqual(["Mission of a", "Mission of b"]);
    letGo();
    await switching;
    expect(await saving).toBe(200);
    expect([missionIn(A), missionIn(B)]).toEqual(["Mission of a", "Words for b"]);
  });

  it("the windows are told last about the project that is open in the end", async () => {
    const [a, b] = [(await server.add("a", A)).data.id, (await server.add("b", B)).data.id];
    server.events.length = 0;
    const { there, letGo } = hold(server.governance, "prepare");
    const first = server.open(b).then(() => undefined);
    await there;
    const second = server.open(a).then(() => undefined);
    await aMoment();
    letGo();
    await Promise.all([first, second]);
    expect((await server.list()).activeRunspaceId).toBe(a);
    const about = { [a]: "a", [b]: "b" };
    expect(
      server.events.map(([type, payload]) => {
        const { metadata, mission, runspaceId } = payload as { metadata?: { projectPath: string }; mission?: string; runspaceId?: string };
        return `${type} ${mission?.at(-1) ?? (metadata ? path.basename(metadata.projectPath) : about[runspaceId!])}`;
      }),
    ).toEqual(["governance.update b", "vision.change b", "runspace.activated b", "governance.update a", "vision.change a", "runspace.activated a"]);
  });

  it("one folder that is added twice is in the list once", async () => {
    const both = await Promise.all([server.add("one", B), server.add("two", B)]);
    expect(both.map((answer) => answer.success).sort()).toEqual([false, true]);
    expect((await server.list()).runspaces).toHaveLength(1);
  });

  it("a directive that is saved while the project is still being opened stays", async () => {
    await atEveryPoint(async (wait, at) => {
      for (const own of [".claude/governance.json", ".forge"]) fs.rmSync(path.join(B, own), { recursive: true, force: true });
      const manager = new GovernanceStateManager(B);
      const opening = manager.prepare();
      await wait();
      await Promise.all([opening, manager.setDirective("Words for b"), manager.appendSentinelLog({ type: "INFO", severity: "low", source: "test", message: "An entry" })]);
      const state = await manager.readState();
      expect(state.constitution.directive, at).toBe("Words for b");
      expect(state.sentinelLog.map((entry) => entry.message), at).toEqual(["An entry"]);
    });
  }, 30_000);
});

describe("what a person wrote for the project before", () => {
  it.each<[string, (forFolder?: string) => request.Test]>([
    ["a mission", (forFolder) => server.save({ mission: "Words for a", forFolder })],
    ["a directive", (forFolder) => request(server.app).put("/governance/directive").send({ directive: "Words for a", forFolder })],
  ])("%s is not saved in the one that another window opened", async (_what, save) => {
    await server.open((await server.add("b", B)).data.id);
    expect((await save(A).expect(409)).body.error).toBe("Another project is open now, so nothing was saved.");
    const all = () => ["VISION.md", "governance.json"].map((file) => path.join(B, ".claude", file)).filter((at) => fs.existsSync(at) && fs.readFileSync(at, "utf-8").includes("Words for a"));
    expect(all()).toEqual([]);
    await save(B).expect(200);
    expect(all()).toHaveLength(1);
  });

  it("is saved before the server stops, and refused with a sentence after that", async () => {
    await server.open((await server.add("b", B)).data.id);
    const { there, letGo } = hold(server.vision, "updateVision");
    const saving = server.save({ mission: "Words for b" }).then((answer) => answer.status);
    await there;
    const stopping = lastTurn({ runspaceManager: server.runspaceManager }, () => server.runspaceManager.shutdown());
    const late = await server.save({ mission: "Late words" });
    expect(late.status).toBe(500);
    letGo();
    await stopping;
    expect(await saving).toBe(200);
    expect([missionIn(A), missionIn(B)]).toEqual(["Mission of a", "Words for b"]);
  });
});

describe("a list with a damaged entry", () => {
  it("starts, and shows the others", async () => {
    const good = (await server.add("b", B)).data;
    const list = JSON.parse(fs.readFileSync(REGISTRY, "utf-8"));
    // The last one is as an older version left it: no realPath, and no name, which the API took then.
    list.runspaces = [null, { id: "x", path: null }, { path: B }, { ...good, realPath: undefined, name: undefined }];
    fs.writeFileSync(REGISTRY, JSON.stringify(list));
    server = await startInA();
    expect((await server.list()).runspaces.map((entry: { id: string }) => entry.id)).toEqual([good.id]);
    await server.open(good.id);
    expect(await server.mission()).toBe("Mission of b");
  });
});

describe("the first vision of a project", () => {
  const first = { mission: "First words", onlyIfNone: true };

  it("is not written over one that came meanwhile, for example with a git pull", async () => {
    fs.rmSync(path.join(A, ".claude/VISION.md"));
    server = await startInA();
    expect(await server.mission()).toBeNull();
    fs.writeFileSync(path.join(A, ".claude/VISION.md"), vision("Pulled words"));
    expect((await server.save(first).expect(409)).body.error).toBe("This project has a vision by now, so nothing was saved. You find it in the Vision view.");
    expect(fs.readFileSync(path.join(A, ".claude/VISION.md"), "utf-8")).toBe(vision("Pulled words"));
  });

  it("is not written over one that comes between the look at the file and the write", async () => {
    fs.writeFileSync(path.join(A, ".claude/VISION.md"), SAMPLE_VISIONS[0]);
    const real = CanonicalVisionSchema.safeParse.bind(CanonicalVisionSchema);
    vi.spyOn(CanonicalVisionSchema, "safeParse").mockImplementationOnce((value) => {
      fs.writeFileSync(path.join(A, ".claude/VISION.md"), vision("Pulled words"));
      return real(value);
    });
    await server.save(first).expect(409);
    expect(fs.readFileSync(path.join(A, ".claude/VISION.md"), "utf-8")).toBe(vision("Pulled words"));
  });

  it("is saved where there is none, and in place of our old sample text", async () => {
    fs.rmSync(path.join(A, ".claude/VISION.md"));
    await server.save(first).expect(200);
    expect(missionIn(A)).toBe("First words");
    fs.writeFileSync(path.join(A, ".claude/VISION.md"), SAMPLE_VISIONS[0]);
    await server.save({ ...first, mission: "Second words" }).expect(200);
    expect(missionIn(A)).toBe("Second words");
  });
});

describe("a governance write that is under way while another project is opened", () => {
  const governance = (folder: string) =>
    [".claude/governance.json", ".forge/governance-runtime.json"].map((file) => {
      const at = path.join(folder, file);
      return fs.existsSync(at) ? (JSON.parse(fs.readFileSync(at, "utf-8")) as Record<string, unknown>) : null;
    });
  const directive = { constitution: { directive: "Words for a" } };
  const entry = { sentinelLog: [{ message: "Words for a" }] };
  const none = { sentinelLog: [] };

  // What each half holds afterwards: governance.json, then .forge/governance-runtime.json.
  it.each<[string, (manager: GovernanceStateManager) => Promise<unknown>, [object | null, object]]>([
    ["a directive", (manager) => manager.setDirective("Words for a"), [directive, none]],
    ["a log entry", (manager) => manager.appendSentinelLog({ type: "INFO", severity: "low", source: "test", message: "Words for a" }), [null, entry]],
    ["a whole state", (manager) => manager.writeState({ ...manager.createInitialState(), ...directive }), [directive, none]],
    ["what is missing at the opening", (manager) => manager.prepare(), [null, none]],
  ])("%s ends whole in the project it was meant for, however far it was", async (_what, write, [tracked, runtime]) => {
    await atEveryPoint(async (wait, at) => {
      for (const folder of [A, B]) for (const own of [".claude/governance.json", ".forge"]) fs.rmSync(path.join(folder, own), { recursive: true, force: true });
      const manager = new GovernanceStateManager(A);
      const writing = write(manager);
      await wait();
      manager.setProjectRoot(B);
      await writing;
      expect(governance(B), at).toEqual([null, null]);
      const [gotTracked, gotRuntime] = governance(A);
      if (tracked) expect(gotTracked, at).toMatchObject(tracked);
      else expect(gotTracked, at).toBeNull();
      expect(gotRuntime, at).toMatchObject(runtime);
    });
  });

  it("the runtime half that is made from an older file ends beside that file", async () => {
    await atEveryPoint(async (wait, at) => {
      for (const folder of [A, B]) fs.rmSync(path.join(folder, ".forge"), { recursive: true, force: true });
      const older = JSON.stringify({ version: 1, constitution: { directive: "Words for a" }, workstreams: [] }, null, 2) + "\n";
      fs.writeFileSync(path.join(A, ".claude/governance.json"), older);
      const manager = new GovernanceStateManager(A);
      const writing = manager.ensureRuntimeState();
      await wait();
      manager.setProjectRoot(B);
      expect(await writing, at).toBe(true);
      expect(governance(B), at).toEqual([null, null]);
      expect(governance(A)[1], at).toMatchObject({ sentinelLog: [] });
      expect(fs.readFileSync(path.join(A, ".claude/governance.json"), "utf-8"), at).toBe(older);
    });
  });
});

describe("a new project", () => {
  it("is added without a word changed in the open one, and keeps each answer of the five steps in its place", async () => {
    const shop = path.join(HOME, "work/shop");
    fs.mkdirSync(shop);
    const { data } = await server.add("shop", shop);
    await server.open(data.id);
    expect(await server.mission()).toBeNull();

    const answers = { mission: "Sell shoes", goals: ["Open the shop"], constraints: ["No debt"], successMetrics: ["3 months of rent"], timeframe: "2 weeks for the shelves" };
    await server.save({ ...visionFromSteps(answers), forFolder: shop }).expect(200);
    server = await startInA();
    await server.open(data.id);
    const read = (await server.save({ forFolder: shop }).expect(200)).body.data;
    expect(read).toMatchObject({
      mission: "Sell shoes",
      strategicGoals: [{ title: "Open the shop" }],
      principles: ["No debt"],
      currentFocus: "Success looks like:\n- 3 months of rent\nTimeframe: 2 weeks for the shelves",
    });
    expect(fs.readFileSync(path.join(A, ".claude/VISION.md"), "utf-8")).toBe(vision("Mission of a"));
  });

  it("leaves the .gitignore that another program put into .forge", async () => {
    fs.mkdirSync(path.join(B, ".forge"));
    fs.writeFileSync(path.join(B, ".forge/.gitignore"), "state.json\n");
    expect((await server.add("b", B)).success).toBe(true);
    expect(fs.readFileSync(path.join(B, ".forge/.gitignore"), "utf-8")).toBe("state.json\n");
  });

  it("is no change to it in git", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: B, encoding: "utf-8" });
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
    await server.open((await server.add("b", B)).data.id);
    fs.writeFileSync(path.join(B, ".forge/governance-runtime.json"), "{}");
    expect(git("status", "--porcelain", "-uall")).toBe("");
  });

  it("has a governance that can be read as soon as it is open", async () => {
    server.events.length = 0;
    await server.open((await server.add("b", B)).data.id);
    expect(server.events.find(([type]) => type === "governance.update")?.[1]).toMatchObject({ constitution: {}, workstreams: [] });
    expect((await request(server.app).get("/governance/state").expect(200)).body.data).toMatchObject({ metadata: { projectPath: B } });
    // A project without a directive does not get a file of ours for it.
    expect(fs.existsSync(path.join(B, ".claude/governance.json"))).toBe(false);
  });

  it("a change cannot give a project another folder", async () => {
    const id = (await server.add("b", B)).data.id;
    const refused = await request(server.app).put(`/runspaces/${id}`).send({ path: A }).expect(400);
    expect(refused.body.error).toContain('"path" of a project cannot be changed');
    expect((await request(server.app).put(`/runspaces/${id}`).send({ displayName: "Bakery" }).expect(200)).body.data).toMatchObject({ path: B, displayName: "Bakery" });
  });

  it("deleting takes it off the list and touches no file in it", async () => {
    const files = (folder: string): string[] =>
      fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const at = path.join(folder, entry.name);
        return entry.isDirectory() ? [at, ...files(at)] : [`${at} ${fs.statSync(at).mtimeMs} ${fs.readFileSync(at, "utf-8")}`];
      });
    for (const folder of [B, A]) {
      const id = (await server.add("x", folder)).data.id;
      await server.open(id);
      const before = files(folder);
      expect(before.length).toBeGreaterThan(3);
      await server.remove(id);
      expect((await server.list()).runspaces).toEqual([]);
      // A is the start folder: it is still open after it left the list, and is not written to for that.
      expect(files(folder)).toEqual(before);
    }
    // The same when the start folder is in the list by a link.
    fs.symlinkSync(A, path.join(HOME, "to-a"));
    const id = (await server.add("x", path.join(HOME, "to-a"))).data.id;
    await server.open(id);
    const before = files(A);
    await server.remove(id);
    expect(files(A)).toEqual(before);
    expect(await server.mission()).toBe("Mission of a");
  });

  it.each<[string, () => void, string]>([
    ["is gone", () => undefined, "is not there any more"],
    ["is a link to another folder now", () => fs.symlinkSync(path.join(HOME, "work/private"), B), "leads to another folder now"],
  ])("is not opened when its folder %s, and nothing is written", async (_what, swap, reason) => {
    fs.mkdirSync(path.join(HOME, "work/private"));
    const id = (await server.add("b", B)).data.id;
    await server.open(id);
    await server.stop(id);
    fs.rmSync(B, { recursive: true });
    swap();
    const answer = await request(server.app).post(`/runspaces/${id}/switch`).expect(400);
    expect(answer.body.error).toContain(reason);
    expect(await server.list()).toMatchObject({ activeRunspaceId: null, openFolder: A });
    expect(await server.mission()).toBe("Mission of a");
    expect(fs.readdirSync(path.join(HOME, "work/private"))).toEqual([]);
    expect(fs.existsSync(B)).toBe(_what !== "is gone");
  });

  it.each<[string, string, () => unknown, string]>([
    ["no name", " ", () => B, "Give the project a name."],
    ["no folder", "x", () => undefined, "Give the whole path of the folder"],
    ["a path that is not whole", "x", () => "work/b", "Give the whole path of the folder"],
    ["a folder that is not there", "x", () => path.join(B, "nothing"), "Path does not exist"],
    ["a file", "x", () => path.join(B, ".claude/VISION.md"), "This is not a folder"],
    ["the root of the disk", "x", () => "/", "The root of the disk cannot be a project."],
    ["the home folder", "x", () => HOME, "Your home folder cannot be a project."],
    ["the home folder by a link", "x", () => path.join(HOME, "link"), "Your home folder cannot be a project."],
    ["a folder that holds the home folder", "x", () => path.dirname(HOME), "This folder holds your home folder"],
    ["a folder that is in the list, by a link", "x", () => path.join(HOME, "to-a"), 'This folder is in the list already: "a".'],
    ["a name that is in the list", "a", () => B, 'There is a project with the name "a" already.'],
  ])("refuses %s and writes nothing", async (_what, name, folder, reason) => {
    fs.symlinkSync(HOME, path.join(HOME, "link"));
    fs.symlinkSync(A, path.join(HOME, "to-a"));
    await server.add("a", A);
    const inHome = fs.readdirSync(path.join(HOME, ".forge")).sort();
    const answer = await server.add(name, folder());
    expect(answer).toMatchObject({ success: false, error: expect.stringContaining(reason) });
    expect((await server.list()).runspaces).toHaveLength(1);
    expect(fs.existsSync(path.join(B, ".forge"))).toBe(false);
    expect(fs.readdirSync(path.join(HOME, ".forge")).sort()).toEqual(inHome);
  });
});
