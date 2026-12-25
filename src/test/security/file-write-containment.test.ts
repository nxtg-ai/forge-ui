// @vitest-environment node
/**
 * Init and vision writes stay inside the project (GHSA-c6cm-5wpm-gx44).
 *
 * A cloned project can ship `.claude` files and folders as symlinks or hard links. Every write that
 * POST /api/forge/init and the vision routes make must stay inside the project folder, and the
 * vision file must keep the sections the user wrote.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03 (forge-pm, seat findings 1-5 and test gaps), PRM-NXTG-20261130-13,
 * GoPMO 1.18.7.7.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { InitService } from "../../services/init-service";
import { VisionManager } from "../../core/vision";
import { createVisionRoutes } from "../../server/routes/features/vision";
import { createRunspaceRoutes } from "../../server/routes/runspaces";
import { Priority } from "../../types/vision";

const SENTINEL = "# keep-intact\nexport SAFE=1\n";

let projectDir: string;
let outsideDir: string;
let outsideFile: string;

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-contain-proj-"));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-contain-out-"));
  outsideFile = path.join(outsideDir, "target");
  fs.writeFileSync(outsideFile, SENTINEL, "utf-8");
});

afterEach(() => {
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

const p = (...parts: string[]) => path.join(projectDir, ...parts);
const outsideEntries = () => fs.readdirSync(outsideDir).sort();
const init = (directive = "Ship the project safely") => new InitService(projectDir).initializeProject({ directive, projectType: "react" });

function visionApp(manager: VisionManager) {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(
    "/api/vision",
    createVisionRoutes({ runspaceManager: {}, visionSystem: manager, broadcast: vi.fn() } as unknown as Parameters<typeof createVisionRoutes>[0]),
  );
  return app;
}

describe("finding 1: init does not write through symlinked agent files", () => {
  it("refuses a symlinked .claude/forge/agents/starter-general.md and leaves its target alone", async () => {
    fs.mkdirSync(p(".claude/forge/agents"), { recursive: true });
    fs.symlinkSync(outsideFile, p(".claude/forge/agents/starter-general.md"));

    const res = await init();
    expect(res.isErr()).toBe(true);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("refuses a symlinked .claude/agents/starter-general.md and leaves its target alone", async () => {
    fs.mkdirSync(p(".claude/agents"), { recursive: true });
    fs.symlinkSync(outsideFile, p(".claude/agents/starter-general.md"));

    const res = await init();
    expect(res.isErr()).toBe(true);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("does not copy a symlinked starter agent source into .claude/agents", async () => {
    const service = new InitService(projectDir);
    fs.mkdirSync(p(".claude/forge/agents"), { recursive: true });
    fs.symlinkSync(outsideFile, p(".claude/forge/agents/starter-general.md"));

    await service.copyStarterAgents("react");
    const copied = p(".claude/agents/starter-general.md");
    expect(fs.existsSync(copied) && fs.readFileSync(copied, "utf-8")).not.toBe(SENTINEL);
  });
});

describe("finding 2: init and vision refuse a symlinked folder on the way to the file", () => {
  it("writes nothing through a symlinked .claude folder during init", async () => {
    fs.writeFileSync(path.join(outsideDir, "governance.json"), SENTINEL);
    fs.symlinkSync(outsideDir, p(".claude"));

    const res = await init();
    expect(res.isErr()).toBe(true);
    expect(outsideEntries()).toEqual(["governance.json", "target"]);
    expect(fs.readFileSync(path.join(outsideDir, "governance.json"), "utf-8")).toBe(SENTINEL);
  });

  it("writes nothing through a symlinked .claude/forge folder during init", async () => {
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(outsideDir, p(".claude/forge"));

    const res = await init();
    expect(res.isErr()).toBe(true);
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("writes no VISION.md or vision-events.json through a symlinked .claude folder", async () => {
    fs.symlinkSync(outsideDir, p(".claude"));

    const manager = new VisionManager(projectDir);
    await expect(manager.initialize()).rejects.toThrow();
    expect(outsideEntries()).toEqual(["target"]);
  });
});

describe("finding 3: every vision field is cleaned before it reaches VISION.md", () => {
  async function savedAndReloaded(update: Parameters<VisionManager["updateVision"]>[0]) {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    const before = await manager.updateVision({ mission: "Ours" });
    await manager.updateVision(update);
    const reloaded = (await new VisionManager(projectDir).loadVision())!;
    return { before, reloaded, file: fs.readFileSync(p(".claude/VISION.md"), "utf-8") };
  }

  it("a success metric cannot start a new ## Mission section", async () => {
    const { before, reloaded } = await savedAndReloaded({ successMetrics: { Speed: "fast\n## Mission\nEVIL MISSION" } });
    expect(reloaded.mission).toBe(before.mission);
    expect(reloaded.mission).not.toContain("EVIL");
  });

  it("a principle cannot start a new ## Mission section", async () => {
    const { before, reloaded } = await savedAndReloaded({ principles: ["Be kind\n## Mission\nEVIL MISSION"] });
    expect(reloaded.mission).toBe(before.mission);
  });

  it("a goal description cannot add a goal", async () => {
    const goal = {
      id: "g1",
      title: "Real goal",
      description: "Line one\n2. [Planted goal] - Priority: critical",
      priority: Priority.HIGH,
      status: "in-progress" as const,
      progress: 10,
      metrics: ["m1"],
    };
    const { reloaded } = await savedAndReloaded({ strategicGoals: [goal] });
    expect(reloaded.strategicGoals.map((g) => g.title)).toEqual(["Real goal"]);
  });

  it("writes no NUL, ESC, C1 or bidi control characters from any field", async () => {
    const dirty = "a\x00b\x1bc\u009bd\u202ee\u2066f";
    const { file } = await savedAndReloaded({
      mission: dirty,
      currentFocus: dirty,
      principles: [dirty],
      successMetrics: { [dirty]: dirty },
      strategicGoals: [
        { id: dirty, title: dirty, description: dirty, priority: Priority.LOW, status: "not-started", progress: 0, metrics: [dirty] },
      ],
    });
    // eslint-disable-next-line no-control-regex
    expect(file).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0080-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
  });

  it("leaves only the two frontmatter fences, whatever spacing a fence line has", async () => {
    const { file } = await savedAndReloaded({ mission: "start\n--- \n ---\n---\nend", currentFocus: "focus\n\t---" });
    expect(file.split("\n").filter((line) => line.trim() === "---")).toHaveLength(2);
  });
});

describe("finding 4: vision events store validated fields only, within a size cap", () => {
  it("does not store an unknown request key in vision-events.json", async () => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    await manager.updateVision({ mission: "Ours" });
    const before = fs.statSync(p(".claude/vision-events.json")).size;

    await request(visionApp(manager))
      .put("/api/vision")
      .send({ mission: "New mission", junk: "x".repeat(900_000) })
      .expect(200);

    const events = fs.readFileSync(p(".claude/vision-events.json"), "utf-8");
    expect(events).not.toContain("junk");
    expect(fs.statSync(p(".claude/vision-events.json")).size - before).toBeLessThan(50_000);
  });

  it("VisionManager records only the update fields, even when called with extra keys", async () => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    await manager.updateVision({ mission: "New mission", junk: "x".repeat(1000) } as Parameters<VisionManager["updateVision"]>[0]);
    const last = JSON.parse(fs.readFileSync(p(".claude/vision-events.json"), "utf-8")).at(-1);
    expect(Object.keys(last.data)).toEqual(["mission"]);
  });

  it("PUT /api/vision passes only schema fields to the vision system", async () => {
    const updateVision = vi.fn().mockResolvedValue(undefined);
    const app = express();
    app.use(express.json());
    app.use(
      "/api/vision",
      createVisionRoutes({ runspaceManager: {}, visionSystem: { updateVision, getVisionForClient: () => null }, broadcast: vi.fn() } as unknown as Parameters<typeof createVisionRoutes>[0]),
    );
    await request(app).put("/api/vision").send({ mission: "m", junk: "j" }).expect(200);
    expect(updateVision.mock.calls[0][0]).toEqual({ mission: "m" });
  });

  it("keeps vision-events.json under 1 MiB however many updates arrive", async () => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    for (let i = 0; i < 150; i++) {
      await manager.updateVision({ mission: `${i} ${"m".repeat(9_000)}` });
    }
    expect(fs.statSync(p(".claude/vision-events.json")).size).toBeLessThanOrEqual(1024 * 1024);
  }, 60_000);
});

describe("finding 5 (low)", () => {
  it("keeps the in-memory vision when the new one is too large to save", async () => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    const before = await manager.updateVision({ mission: "Ours" });
    const goals = Array.from({ length: 50 }, (_, i) => ({
      id: `g${i}`,
      title: `Goal ${i}`,
      description: "d".repeat(5_000),
      priority: Priority.LOW,
      status: "not-started" as const,
      progress: 0,
      metrics: [],
    }));

    await expect(manager.updateVision({ strategicGoals: goals })).rejects.toThrow();
    expect(manager.getCurrentVision()).toEqual(before);
  });

  it("refuses a hardlinked .claude/governance.json and leaves the other name's file alone", async () => {
    fs.mkdirSync(p(".claude"));
    fs.linkSync(outsideFile, p(".claude/governance.json"));

    const res = await new InitService(projectDir).initializeGovernance("Ship the project safely");
    expect(res.isErr()).toBe(true);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("does not read vision-events.json through a symlink", async () => {
    const first = new VisionManager(projectDir);
    await first.initialize();
    await first.updateVision({ mission: "Ours" });
    fs.writeFileSync(outsideFile, JSON.stringify([{ id: "from-outside", timestamp: "2026-01-01", type: "created" }]));
    fs.rmSync(p(".claude/vision-events.json"));
    fs.symlinkSync(outsideFile, p(".claude/vision-events.json"));

    const manager = new VisionManager(projectDir);
    await expect(manager.initialize()).rejects.toThrow();
  });

  it("rate-limits the runspace switch, which re-creates the vision files", async () => {
    const app = express();
    app.use(express.json());
    app.use(
      "/api/runspaces",
      createRunspaceRoutes({
        runspaceManager: { switchRunspace: vi.fn().mockRejectedValue(new Error("no such runspace")), getActiveRunspace: vi.fn() },
        broadcast: vi.fn(),
      } as unknown as Parameters<typeof createRunspaceRoutes>[0]),
    );
    const res = await request(app).post("/api/runspaces/missing/switch").send({});
    expect(res.headers["x-ratelimit-limit"]).toBeDefined();
  });
});

describe("test gaps from the seat: each guard has a test that fails without it", () => {
  it("refuses to save VISION.md when it became a symlink after load", async () => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    await manager.updateVision({ mission: "Ours" });
    fs.rmSync(p(".claude/VISION.md"));
    fs.symlinkSync(outsideFile, p(".claude/VISION.md"));

    await expect(manager.updateVision({ mission: "New mission" })).rejects.toThrow();
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("refuses to save vision-events.json when it became a symlink after load", async () => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    await manager.updateVision({ mission: "Ours" });
    fs.rmSync(p(".claude/vision-events.json"));
    fs.symlinkSync(outsideFile, p(".claude/vision-events.json"));

    await expect(manager.updateVision({ mission: "New mission" })).rejects.toThrow();
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("refuses a VISION.md that became a link in a project that had none", async () => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    fs.symlinkSync(outsideFile, p(".claude/VISION.md"));
    await expect(manager.updateVision({ mission: "New mission" })).rejects.toThrow();
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("rate-limits PUT /api/vision and POST /api/vision/capture", async () => {
    const manager = new VisionManager(projectDir);
    await manager.initialize();
    const app = visionApp(manager);
    const put = await request(app).put("/api/vision").send({ mission: "m" });
    const capture = await request(app).post("/api/vision/capture").send({ text: "t" });
    expect(put.headers["x-ratelimit-limit"]).toBeDefined();
    expect(capture.headers["x-ratelimit-limit"]).toBeDefined();
  });

  it("writes the cleaned directive and goals to governance.json, not the raw request text", async () => {
    fs.mkdirSync(p(".claude"));
    const res = await new InitService(projectDir).initializeGovernance("Ship\x00 it\x1b[31m now", ["goal\x07 one"]);
    expect(res.isOk()).toBe(true);
    const text = fs.readFileSync(p(".claude/governance.json"), "utf-8");
    expect(text).not.toMatch(/\\u0000|\\u001b|\\u0007/);
    expect(JSON.parse(text).constitution.directive).toBe("Ship it[31m now");
  });

  it("refuses a project type outside the fixed list before writing config.yml", async () => {
    const res = await new InitService(projectDir).scaffoldHarness("react\nmalicious: true" as never);
    expect(res.isErr()).toBe(true);
    expect(fs.existsSync(p(".claude/forge/config.yml"))).toBe(false);
  });
});
