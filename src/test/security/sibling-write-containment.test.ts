// @vitest-environment node
/**
 * GHSA-c6cm-5wpm-gx44 round 4 (forge-pm seat 3, NEXUS 20278f7): the sibling writers S1 to S4, and
 * the bootstrap and delete paths found by the raw-write ban, write and delete only inside the
 * project.
 * - S1: GET /api/compliance/sbom saves .claude/reports/sbom-<date>.json.
 * - S2: POST /api/runspaces creates .forge/{vision.json,mcp-config.json,.gitignore,history}.
 * - S3: the feedback routes create and rewrite data/feedback.json.
 * - S4: an agent worker creates .claude/agent-workers/<id> at boot.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03, PRM-NXTG-20261130-13.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import express from "express";
import request from "supertest";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { ComplianceService } from "../../services/compliance-service";
import { RunspaceManager } from "../../core/runspace-manager";
import { createForgeRoutes } from "../../server/routes/forge";
import { AgentWorker } from "../../server/workers/AgentWorker";
import { BootstrapService } from "../../core/bootstrap";
import { CheckpointManager } from "../../core/checkpoint-manager";

const SENTINEL = "# keep-intact\nexport SAFE=1\n";

let projectDir: string;
let outsideDir: string;
let outsideFile: string;

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-sib-proj-"));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-sib-out-"));
  outsideFile = path.join(outsideDir, "target");
  fs.writeFileSync(outsideFile, SENTINEL, "utf-8");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

const p = (...parts: string[]) => path.join(projectDir, ...parts);
const outsideEntries = () => fs.readdirSync(outsideDir).sort();
const today = () => new Date().toISOString().split("T")[0];
const settle = () => new Promise((r) => setTimeout(r, 100));

function writePackageJson(): void {
  fs.writeFileSync(p("package.json"), JSON.stringify({ name: "victim", version: "1.0.0", license: "MIT", dependencies: {} }));
}

describe("S1: the SBOM copy stays inside the project", () => {
  it("does not write through a symlinked .claude/reports/sbom-<date>.json", async () => {
    writePackageJson();
    fs.mkdirSync(p(".claude/reports"), { recursive: true });
    fs.symlinkSync(outsideFile, p(`.claude/reports/sbom-${today()}.json`));
    const result = await new ComplianceService(projectDir).generateSBOM();
    expect(result.isOk()).toBe(true);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("writes nothing through a symlinked .claude/reports folder", async () => {
    writePackageJson();
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(outsideDir, p(".claude/reports"));
    await new ComplianceService(projectDir).generateSBOM();
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("still saves the SBOM in a normal project", async () => {
    writePackageJson();
    await new ComplianceService(projectDir).generateSBOM();
    expect(JSON.parse(fs.readFileSync(p(`.claude/reports/sbom-${today()}.json`), "utf-8")).bomFormat).toBe("CycloneDX");
  });
});

describe("S2: a new runspace's .forge files stay inside the project", () => {
  type Structure = { createProjectStructure(r: { path: string; vision?: unknown; mcpConfig?: unknown }): Promise<void> };
  const create = (r: { path: string; vision?: unknown; mcpConfig?: unknown }) =>
    (new RunspaceManager() as unknown as Structure).createProjectStructure(r);

  it("does not write through a symlinked .forge/.gitignore", async () => {
    fs.mkdirSync(p(".forge"));
    fs.symlinkSync(outsideFile, p(".forge/.gitignore"));
    await expect(create({ path: projectDir })).rejects.toThrow();
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("does not write through a symlinked .forge/vision.json", async () => {
    fs.mkdirSync(p(".forge"));
    fs.symlinkSync(outsideFile, p(".forge/vision.json"));
    await expect(create({ path: projectDir, vision: { mission: "x" } })).rejects.toThrow();
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("creates nothing through a symlinked .forge folder", async () => {
    fs.symlinkSync(outsideDir, p(".forge"));
    await expect(create({ path: projectDir, vision: { mission: "x" }, mcpConfig: { servers: [] } })).rejects.toThrow();
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("creates the structure in a normal project", async () => {
    await create({ path: projectDir, vision: { mission: "x" }, mcpConfig: { servers: [] } });
    expect(fs.statSync(p(".forge/history/sessions")).isDirectory()).toBe(true);
    expect(JSON.parse(fs.readFileSync(p(".forge/vision.json"), "utf-8"))).toEqual({ mission: "x" });
    expect(fs.readFileSync(p(".forge/.gitignore"), "utf-8")).toContain("history/");
  });

  it("deleting a runspace's files removes a symlinked .forge itself, not what it points to", async () => {
    fs.writeFileSync(path.join(outsideDir, "keep.json"), "{}");
    fs.symlinkSync(outsideDir, p(".forge"));
    const manager = new RunspaceManager();
    type Internals = { runspaces: Map<string, unknown>; saveRegistry(): Promise<void> };
    const internals = manager as unknown as Internals;
    internals.runspaces.set("r1", { id: "r1", path: projectDir, displayName: "r1", status: "stopped" });
    vi.spyOn(internals, "saveRegistry").mockResolvedValue(undefined);
    await manager.deleteRunspace("r1", true);
    expect(outsideEntries()).toEqual(["keep.json", "target"]);
    expect(fs.existsSync(p(".forge"))).toBe(false);
  });
});

describe("S3: the feedback file stays inside the project", () => {
  function app() {
    const a = express();
    a.use(express.json());
    const ctx = { projectRoot: projectDir, runspaceManager: {}, broadcast: () => undefined, getWsClientCount: () => 0, sentryReady: false };
    a.use("/api", createForgeRoutes(ctx as never));
    return a;
  }
  const feedback = { rating: 4, category: "bug", description: "a description long enough" };

  it("creates no file through a dangling data/feedback.json symlink at startup", async () => {
    fs.mkdirSync(p("data"));
    const created = path.join(outsideDir, "created-by-boot");
    fs.symlinkSync(created, p("data/feedback.json"));
    app();
    await settle();
    expect(fs.existsSync(created)).toBe(false);
  });

  it("does not rewrite a symlinked data/feedback.json on POST /feedback", async () => {
    fs.mkdirSync(p("data"));
    fs.writeFileSync(outsideFile, "[]");
    fs.symlinkSync(outsideFile, p("data/feedback.json"));
    const res = await request(app()).post("/api/feedback").send(feedback);
    expect(res.status).toBe(500);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe("[]");
  });

  it("writes nothing through a symlinked data folder", async () => {
    fs.symlinkSync(outsideDir, p("data"));
    await request(app()).post("/api/feedback").send(feedback);
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("stores and lists feedback in a normal project", async () => {
    const a = app();
    expect((await request(a).post("/api/feedback").send(feedback)).status).toBe(200);
    const list = await request(a).get("/api/feedback");
    expect(list.body.data.feedback ?? list.body.data).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(p("data/feedback.json"), "utf-8"))).toHaveLength(1);
  });

  it("keeps every entry when several are sent at once", async () => {
    const a = app();
    const sent = await Promise.all(Array.from({ length: 5 }, () => request(a).post("/api/feedback").send(feedback)));
    expect(sent.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200]);
    expect(JSON.parse(fs.readFileSync(p("data/feedback.json"), "utf-8"))).toHaveLength(5);
  });
});

describe("S4: an agent worker's folder stays inside the project", () => {
  it("creates nothing through a symlinked .claude and refuses to spawn", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(projectDir);
    fs.symlinkSync(outsideDir, p(".claude"));
    const worker = new AgentWorker("w-test");
    await expect(worker.spawn()).rejects.toThrow(/symlink/);
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("creates nothing through a symlinked .claude/agent-workers", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(projectDir);
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(outsideDir, p(".claude/agent-workers"));
    await expect(new AgentWorker("w-test").spawn()).rejects.toThrow();
    expect(outsideEntries()).toEqual(["target"]);
  });
});

describe("bootstrap writes and rollbacks stay inside the project", () => {
  type Internals = {
    createDirectoryStructure(projectPath: string): Promise<void>;
    setupClaudeIntegration(projectPath: string): Promise<void>;
    initializeConfiguration(projectPath: string): Promise<void>;
    createInstallationSteps(
      options: { projectPath: string; skipDependencies?: boolean },
      state: Record<string, unknown>,
    ): Array<{ name: string; rollback(): Promise<void> }>;
  };
  const service = () => new BootstrapService({} as never) as unknown as Internals;

  it("creates no folder through a symlinked .claude", async () => {
    fs.symlinkSync(outsideDir, p(".claude"));
    await expect(service().createDirectoryStructure(projectDir)).rejects.toThrow();
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("does not write through a symlinked .claude/forge.config.json or plugin.json", async () => {
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(outsideFile, p(".claude/forge.config.json"));
    fs.symlinkSync(outsideFile, p(".claude/plugin.json"));
    await expect(service().initializeConfiguration(projectDir)).rejects.toThrow();
    await expect(service().setupClaudeIntegration(projectDir)).rejects.toThrow();
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("the config rollback deletes nothing through a symlinked .claude", async () => {
    fs.writeFileSync(path.join(outsideDir, "forge.config.json"), "{}");
    fs.symlinkSync(outsideDir, p(".claude"));
    const steps = service().createInstallationSteps({ projectPath: projectDir, skipDependencies: true }, { hasGit: true, exists: true });
    await steps.find((s) => s.name === "Initialize configuration")!.rollback();
    expect(outsideEntries()).toEqual(["forge.config.json", "target"]);
  });

  it("writes the configuration in a normal project", async () => {
    await service().createDirectoryStructure(projectDir);
    await service().setupClaudeIntegration(projectDir);
    await service().initializeConfiguration(projectDir);
    expect(fs.statSync(p(".claude/agents")).isDirectory()).toBe(true);
    expect(JSON.parse(fs.readFileSync(p(".claude/forge.config.json"), "utf-8")).version).toBe("3.0.0");
  });
});

describe("deletes in a verified folder go through contained-fs", () => {
  it("clearing a checkpoint deletes nothing through a symlinked .forge", async () => {
    fs.writeFileSync(path.join(outsideDir, "keep.json"), "{}");
    fs.symlinkSync(outsideDir, p(".forge"));
    await new CheckpointManager(projectDir).clearCheckpoint("keep");
    expect(outsideEntries()).toEqual(["keep.json", "target"]);
  });
});
