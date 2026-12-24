// @vitest-environment node
/**
 * Adapter and vision-service writes stay inside the project (GHSA-c6cm-5wpm-gx44).
 *
 * ClaudeCodeAdapter.writeFile/setMemory, MockAdapter.writeFile and VisionService.saveVision/
 * captureVision write through src/services/contained-fs.ts. A project can ship a folder or file
 * as a symlink to somewhere outside it; each test plants one and checks the outside is untouched,
 * and that an absolute path outside the project is refused. Real temp dirs, no fs mocks.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03, PRM-NXTG-20261130-13.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { ClaudeCodeAdapter } from "../../adapters/claude-code";
import { MockAdapter } from "../../adapters/mock";
import { VisionService, VisionCaptureData } from "../../services/vision-service";
import { ContainedPathError } from "../../services/contained-fs";

const SENTINEL = "# keep-intact\nexport SAFE=1\n";

let projectDir: string;
let outsideDir: string;
let outsideFile: string;

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-adapter-proj-"));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-adapter-out-"));
  outsideFile = path.join(outsideDir, "target");
  fs.writeFileSync(outsideFile, SENTINEL, "utf-8");
  // The adapters write inside the project they run in: process.cwd().
  vi.spyOn(process, "cwd").mockReturnValue(projectDir);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

const p = (...parts: string[]) => path.join(projectDir, ...parts);
const outsideEntries = () => fs.readdirSync(outsideDir).sort();

describe("ClaudeCodeAdapter.writeFile stays inside the project", () => {
  it("writes a regular file inside the project", async () => {
    await new ClaudeCodeAdapter().writeFile(p("docs", "note.md"), "hello");
    expect(fs.readFileSync(p("docs", "note.md"), "utf-8")).toBe("hello");
  });

  it("refuses a symlinked folder and writes nothing outside", async () => {
    fs.symlinkSync(outsideDir, p("docs"));
    await expect(new ClaudeCodeAdapter().writeFile(p("docs", "note.md"), "pwned")).rejects.toThrow(ContainedPathError);
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("refuses a symlinked file and leaves its target alone", async () => {
    fs.symlinkSync(outsideFile, p("note.md"));
    await expect(new ClaudeCodeAdapter().writeFile(p("note.md"), "pwned")).rejects.toThrow(ContainedPathError);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("refuses an absolute path outside the project", async () => {
    await expect(new ClaudeCodeAdapter().writeFile(path.join(outsideDir, "new.md"), "pwned")).rejects.toThrow(
      ContainedPathError,
    );
    expect(outsideEntries()).toEqual(["target"]);
  });
});

describe("ClaudeCodeAdapter.setMemory stays inside .forge/memory", () => {
  it("writes entries into .forge/memory", async () => {
    await new ClaudeCodeAdapter().setMemory({ entries: { "notes.md": "remember" } });
    expect(fs.readFileSync(p(".forge", "memory", "notes.md"), "utf-8")).toBe("remember");
  });

  it("refuses a symlinked .forge/memory folder and writes nothing outside", async () => {
    fs.mkdirSync(p(".forge"));
    fs.symlinkSync(outsideDir, p(".forge", "memory"));
    await expect(new ClaudeCodeAdapter().setMemory({ entries: { "notes.md": "pwned" } })).rejects.toThrow(
      ContainedPathError,
    );
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("refuses a symlinked memory entry and leaves its target alone", async () => {
    fs.mkdirSync(p(".forge", "memory"), { recursive: true });
    fs.symlinkSync(outsideFile, p(".forge", "memory", "notes.md"));
    await expect(new ClaudeCodeAdapter().setMemory({ entries: { "notes.md": "pwned" } })).rejects.toThrow(
      ContainedPathError,
    );
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("refuses an entry key that climbs out of the memory folder", async () => {
    const escape = path.relative(p(".forge", "memory"), path.join(outsideDir, "escaped.md"));
    await expect(new ClaudeCodeAdapter().setMemory({ entries: { [escape]: "pwned" } })).rejects.toThrow(
      ContainedPathError,
    );
    expect(outsideEntries()).toEqual(["target"]);
  });
});

describe("MockAdapter.writeFile stays inside the project", () => {
  const adapter = () => {
    const a = new MockAdapter();
    a.configure({ simulateDelay: false });
    return a;
  };

  it("writes a regular file inside the project", async () => {
    await adapter().writeFile(p("out", "file.txt"), "ok");
    expect(fs.readFileSync(p("out", "file.txt"), "utf-8")).toBe("ok");
  });

  it("refuses a symlinked folder and writes nothing outside", async () => {
    fs.symlinkSync(outsideDir, p("out"));
    await expect(adapter().writeFile(p("out", "file.txt"), "pwned")).rejects.toThrow(ContainedPathError);
    expect(outsideEntries()).toEqual(["target"]);
  });

  it("refuses a symlinked file and leaves its target alone", async () => {
    fs.symlinkSync(outsideFile, p("file.txt"));
    await expect(adapter().writeFile(p("file.txt"), "pwned")).rejects.toThrow(ContainedPathError);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
  });

  it("refuses an absolute path outside the project", async () => {
    await expect(adapter().writeFile(path.join(outsideDir, "new.txt"), "pwned")).rejects.toThrow(ContainedPathError);
    expect(outsideEntries()).toEqual(["target"]);
  });
});

describe("VisionService writes stay inside the project", () => {
  async function initialized(config: { visionPath?: string; capturesPath?: string } = {}) {
    const service = new VisionService({
      name: "ContainmentVision",
      projectRoot: projectDir,
      autoSave: false,
      validateOnSave: false,
      ...config,
    });
    await service.initialize();
    await service.updateVision({ mission: "Ours", goals: ["One"] }); // in memory; nothing on disk yet
    const vision = service.getVision();
    if (vision.isErr()) throw vision.error;
    return { service, vision: vision.value };
  }

  const capture = (vision: VisionCaptureData["vision"]): VisionCaptureData => ({
    capturedAt: new Date(),
    capturedBy: "test",
    engagementMode: "builder",
    vision,
  });

  it("saves the vision inside the project", async () => {
    const { service, vision } = await initialized();
    fs.rmSync(p(".claude"), { recursive: true, force: true });
    const result = await service.saveVision(vision);
    expect(result.isOk()).toBe(true);
    expect(fs.readFileSync(p(".claude", "VISION.md"), "utf-8")).toContain("## Mission");
    await service.dispose();
  });

  it("refuses a symlinked .claude folder and writes nothing outside", async () => {
    const { service, vision } = await initialized();
    fs.rmSync(p(".claude"), { recursive: true, force: true });
    fs.symlinkSync(outsideDir, p(".claude"));
    const result = await service.saveVision(vision);
    expect(result.isErr()).toBe(true);
    expect(outsideEntries()).toEqual(["target"]);
    await service.dispose();
  });

  it("refuses a symlinked VISION.md and leaves its target alone", async () => {
    const { service, vision } = await initialized();
    fs.mkdirSync(p(".claude"), { recursive: true });
    fs.symlinkSync(outsideFile, p(".claude", "VISION.md"));
    const result = await service.saveVision(vision);
    expect(result.isErr()).toBe(true);
    expect(fs.readFileSync(outsideFile, "utf-8")).toBe(SENTINEL);
    await service.dispose();
  });

  it("refuses a visionPath outside the project", async () => {
    const { service, vision } = await initialized();
    (service as unknown as { config: { visionPath: string } }).config.visionPath = path.join(outsideDir, "VISION.md");
    const result = await service.saveVision(vision);
    expect(result.isErr()).toBe(true);
    expect(outsideEntries()).toEqual(["target"]);
    await service.dispose();
  });

  it("refuses a symlinked captures folder and writes nothing outside", async () => {
    const { service, vision } = await initialized();
    fs.mkdirSync(p(".claude"), { recursive: true });
    fs.symlinkSync(outsideDir, p(".claude", "vision-captures"));
    const result = await service.captureVision(capture(vision));
    expect(result.isErr()).toBe(true);
    expect(outsideEntries()).toEqual(["target"]);
    await service.dispose();
  });

  it("refuses a capturesPath outside the project", async () => {
    const { service, vision } = await initialized({ capturesPath: path.join(outsideDir, "captures") });
    const result = await service.captureVision(capture(vision));
    expect(result.isErr()).toBe(true);
    expect(outsideEntries()).toEqual(["target"]);
    await service.dispose();
  });
});
