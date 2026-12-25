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
import { GovernanceStateManager } from "../../services/governance-state-manager";
import { visionFromSteps } from "../../components/project-vision";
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

beforeEach(async () => {
  for (const [folder, mission] of [[A, "Mission of a"], [B, "Mission of b"]]) {
    fs.mkdirSync(path.join(folder, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(folder, ".claude/VISION.md"), vision(mission));
  }
  server = await startInA();
});
afterEach(() => {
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
    const a = (await server.add("a", A)).data.id;
    await server.open(b);
    const refused = await server.save({ mission: "Words for a", projectId: a }).expect(409);
    expect(refused.body).toMatchObject({ success: false, error: "Another project is open now, so nothing was saved." });
    expect([missionIn(A), missionIn(B)]).toEqual(["Mission of a", "Mission of b"]);
    await server.save({ mission: "Words for b", projectId: b }).expect(200);
    expect([missionIn(A), missionIn(B)]).toEqual(["Mission of a", "Words for b"]);
    expect(fs.readFileSync(path.join(B, ".claude/VISION.md"), "utf-8")).not.toContain(b);
  });
});

describe("a governance write that is under way while another project is opened", () => {
  const governance = (folder: string) =>
    [".claude/governance.json", ".forge/governance-runtime.json"].map((file) => {
      const at = path.join(folder, file);
      return fs.existsSync(at) ? fs.readFileSync(at, "utf-8") : null;
    });

  it.each<[string, (manager: GovernanceStateManager) => Promise<unknown>]>([
    ["a directive", (manager) => manager.setDirective("Words for a")],
    ["a log entry", (manager) => manager.appendSentinelLog({ type: "INFO", severity: "low", source: "test", message: "Words for a" })],
    ["a whole state", (manager) => manager.writeState({ ...manager.createInitialState(), constitution: { directive: "Words for a" } })],
  ])("%s ends in the project it was meant for, however far it was", async (_what, write) => {
    for (let ticks = 0; ticks < 40; ticks++) {
      for (const folder of [A, B]) for (const own of [".claude/governance.json", ".forge"]) fs.rmSync(path.join(folder, own), { recursive: true, force: true });
      const manager = new GovernanceStateManager(A);
      const writing = write(manager);
      for (let i = 0; i < ticks; i++) await new Promise((next) => setImmediate(next));
      manager.setProjectRoot(B);
      await writing;
      expect(governance(B), `after ${ticks} ticks`).toEqual([null, null]);
      expect(governance(A).join()).toContain("Words for a");
    }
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
    await server.save({ ...visionFromSteps(answers), projectId: data.id }).expect(200);
    server = await startInA();
    await server.open(data.id);
    const read = (await server.save({ projectId: data.id }).expect(200)).body.data;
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

  it("deleting takes it off the list and touches no file in it", async () => {
    const files = (folder: string): string[] =>
      fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const at = path.join(folder, entry.name);
        return entry.isDirectory() ? [at, ...files(at)] : [`${at} ${fs.statSync(at).mtimeMs} ${fs.readFileSync(at, "utf-8")}`];
      });
    const id = (await server.add("b", B)).data.id;
    await server.open(id);
    const before = files(B);
    expect(before.length).toBeGreaterThan(3);
    await server.remove(id);
    expect((await server.list()).runspaces).toEqual([]);
    expect(files(B)).toEqual(before);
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
