// @vitest-environment node
/**
 * Every reader of a project file reads an ordinary file up to a limit, and what it does not read it
 * does not replace.
 *
 * NEXUS: GoPMO 1.18.7.7.11.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import express from "express";
import request from "supertest";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

// Some readers look in the home folder; os.homedir() does not follow process.env.HOME in a worker.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("os")>();
  const homedir = () => home.dir || actual.homedir();
  return { ...actual, default: { ...actual, homedir }, homedir };
});

import { ClaudeCodeAdapter } from "../../adapters/claude-code";
import { BootstrapService } from "../../core/bootstrap";
import { HealthMonitor } from "../../maintenance/health-monitor";
import { PatternScanner } from "../../maintenance/pattern-scanner";
import { AlertingSystem } from "../../monitoring/alerts";
import { testDependencies, testStateManagement } from "../../monitoring/diagnostics/tests";
import { ErrorTracker } from "../../monitoring/errors";
import { AgentMarketplace } from "../../server/agent-marketplace";
import type { RouteContext } from "../../server/route-context";
import { createGovernanceRoutes } from "../../server/routes/governance";
import { ComplianceService } from "../../services/compliance-service";
import { MAX_LISTED_FILE_BYTES, MAX_PROJECT_READ_BYTES } from "../../services/contained-fs";
import { VisionService } from "../../services/vision-service";
import { getIntelligenceContext } from "../../utils/intelligence-injector";
import { parseMemoryMd } from "../../utils/intelligence-parser";

const STORE_LIMIT = 16 * 1024 * 1024;
let dir: string;
const p = (file: string) => path.join(dir, file);

/** Private readers that a public call reaches only after starting npm or git. */
const inner = <T>(target: object, method: string, ...args: unknown[]) =>
  (target as Record<string, (...a: unknown[]) => Promise<T>>)[method](...args);

const SECTION = "## Critical Rules\n### MARKER must never be skipped\n- MARKER is critical and must always be followed in this project\n- Decision: MARKER stays\n";
const vision = () => new VisionService({ name: "v", projectRoot: dir });
const memoryRoute = async () => {
  const app = express();
  app.use(createGovernanceRoutes({ projectRoot: "/x/proj" } as unknown as RouteContext));
  return JSON.stringify((await request(app).get("/memory-insights")).body);
};

const apiDocument = async (kind: string) => {
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  vi.resetModules(); // the router keeps the document it read
  const app = express();
  app.use((await import("../../server/swagger")).default);
  return (await request(app).get(`/api/docs/openapi.${kind}`)).text;
};

interface Reader {
  file: string;
  content: string;
  limit: number;
  /** Something that holds MARKER when the file was read. */
  read: () => Promise<unknown>;
}

const pkg = (extra: object) => JSON.stringify({ name: "n", version: "1.0.0", ...extra });
const READERS: Record<string, Reader> = {
  "compliance, tech stack": {
    file: "package.json", content: pkg({ license: "MARKER", dependencies: { MARKER: "1" } }), limit: MAX_PROJECT_READ_BYTES,
    read: () => inner(new ComplianceService(dir), "getTechStack"),
  },
  "compliance, dependency list": {
    file: "package.json", content: pkg({ dependencies: { MARKER: "1" } }), limit: MAX_PROJECT_READ_BYTES,
    read: async () => { await inner(new ComplianceService(dir), "scanDependencies"); return "MARKER"; },
  },
  "vision service, VISION.md": {
    file: ".claude/VISION.md", content: "---\nversion: 1\n---\n\n# Vision\n\n## Mission\nMARKER\n", limit: MAX_PROJECT_READ_BYTES,
    read: async () => (await vision().loadCanonicalVision()).unwrap(),
  },
  "vision service, captures": {
    file: ".claude/vision-captures/a.yaml", content: "mission: MARKER\n", limit: MAX_LISTED_FILE_BYTES,
    read: async () => (await vision().loadVisionCaptures()).unwrap(),
  },
  "bootstrap, config": {
    file: ".claude/forge.config.json", content: '{"version":"MARKER"}', limit: MAX_PROJECT_READ_BYTES,
    read: () => inner(new BootstrapService(dir), "detectCurrentState", dir),
  },
  "pattern scanner, tasks": {
    file: "tasks/a.json", content: JSON.stringify({ completedAt: new Date(), context: "MARKER" }), limit: MAX_LISTED_FILE_BYTES,
    read: () => inner(new PatternScanner({} as never, { taskHistoryDir: p("tasks") }), "scanTaskCompletions"),
  },
  "pattern scanner, corrections": {
    file: "corrections/a.json", content: JSON.stringify({ timestamp: new Date(), context: "MARKER" }), limit: MAX_LISTED_FILE_BYTES,
    read: () => inner(new PatternScanner({} as never, { correctionLogsDir: p("corrections") }), "scanUserCorrections"),
  },
  "diagnostics, package.json": {
    file: "package.json", content: pkg({ dependencies: { a: "1" } }), limit: MAX_PROJECT_READ_BYTES,
    read: async () => { fs.mkdirSync(p("node_modules"), { recursive: true }); return (await testDependencies(dir)).passed && "MARKER"; },
  },
  "diagnostics, state": {
    file: ".claude/state/current.json", content: '{"version":"1","projectName":"n","timestamp":"t"}', limit: MAX_PROJECT_READ_BYTES,
    read: async () => (await testStateManagement(dir)).passed && "MARKER",
  },
  "agent marketplace": {
    file: "agents/a.md", content: "---\nname: MARKER\ndescription: d\n---\ntext\n", limit: MAX_LISTED_FILE_BYTES,
    read: async () => { const m = new AgentMarketplace(p("agents")); await m.scanInstalled(); return m.getAll(); },
  },
  "error store": {
    file: ".claude/monitoring/errors.json", content: JSON.stringify({ errors: [{ id: "MARKER" }] }), limit: STORE_LIMIT,
    read: async () => [...(new ErrorTracker(dir) as unknown as { errors: Map<string, unknown> }).errors.keys()],
  },
  "alert store": {
    file: ".claude/monitoring/alerts.json", content: JSON.stringify({ alerts: [{ id: "MARKER" }] }), limit: STORE_LIMIT,
    read: async () => new AlertingSystem(dir).getActiveAlerts(),
  },
  "intelligence cards": {
    file: "MEMORY.md", content: SECTION, limit: MAX_PROJECT_READ_BYTES,
    read: () => parseMemoryMd(p("MEMORY.md")),
  },
  "intelligence for a prompt": {
    file: ".claude/projects/a-nxtg-forge/memory/MEMORY.md", content: SECTION, limit: MAX_PROJECT_READ_BYTES,
    read: () => { home.dir = dir; return getIntelligenceContext(); },
  },
  "memory insights route": {
    file: ".claude/projects/-x-proj/memory/MEMORY.md", content: SECTION, limit: MAX_PROJECT_READ_BYTES,
    read: () => { home.dir = dir; return memoryRoute(); },
  },
  "API document as JSON": {
    file: "docs/api/openapi.yaml", content: "openapi: MARKER\n", limit: STORE_LIMIT,
    read: () => apiDocument("json"),
  },
  "API document as YAML": {
    file: "docs/api/openapi.yaml", content: "openapi: MARKER\n", limit: STORE_LIMIT,
    read: () => apiDocument("yaml"),
  },
  "adapter, any file": {
    file: "a.txt", content: "MARKER\n", limit: MAX_PROJECT_READ_BYTES,
    read: () => new ClaudeCodeAdapter().readFile(p("a.txt")),
  },
  "adapter, memory": {
    file: "MEMORY.md", content: "MARKER\n", limit: MAX_PROJECT_READ_BYTES,
    read: () => {
      const adapter = new ClaudeCodeAdapter();
      vi.spyOn(adapter as unknown as { getNativeMemoryPath: () => Promise<string> }, "getNativeMemoryPath").mockResolvedValue(p("MEMORY.md"));
      return adapter.getMemory();
    },
  },
};

const saw = async (reader: Reader) => JSON.stringify((await reader.read().catch(() => null)) ?? "").includes("MARKER");
const put = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(p(file)), { recursive: true });
  fs.writeFileSync(p(file), content);
};
/** The content, still valid, made `size` bytes long. */
const padTo = (content: string, size: number) => (content.endsWith("\n") ? content + "\n".repeat(size - content.length) : content.padEnd(size));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-readers-"));
});
afterEach(() => {
  home.dir = "";
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.each(Object.entries(READERS))("%s", (_name, reader) => {
  it("reads an ordinary file, also through a link", async () => {
    put(reader.file, reader.content);
    expect(await saw(reader)).toBe(true);
    if (process.platform === "win32") return;
    fs.renameSync(p(reader.file), p("elsewhere"));
    fs.symlinkSync(p("elsewhere"), p(reader.file));
    expect(await saw(reader)).toBe(true);
  }, 30_000);

  it("does not read a file over the limit", async () => {
    put(reader.file, padTo(reader.content, reader.limit + 1));
    expect(await saw(reader)).toBe(false);
  }, 30_000);

  it.runIf(process.platform === "linux")("does not read a device or wait on a pipe", async () => {
    fs.mkdirSync(path.dirname(p(reader.file)), { recursive: true });
    fs.symlinkSync("/dev/zero", p(reader.file));
    expect(await saw(reader)).toBe(false);
    fs.rmSync(p(reader.file));
    execFileSync("mkfifo", [p(reader.file)]);
    expect(await saw(reader)).toBe(false);
  }, 30_000);
});

describe("a file that was not loaded is not replaced", () => {
  const big = (content: string, limit: number) => padTo(content, limit + 1);

  it("health check reports a config file over the limit", async () => {
    put(".claude/config.json", big("{}", MAX_PROJECT_READ_BYTES));
    const check = await inner<unknown>(new HealthMonitor({ projectRoot: dir }), "checkConfigIntegrity");
    expect(JSON.stringify(check)).toContain("over the");
  }, 30_000);

  it.each([
    ["errors", STORE_LIMIT, () => { const t = new ErrorTracker(dir); return async () => { t.stop(); await t.flush(); }; }],
    ["alerts", STORE_LIMIT, () => { const a = new AlertingSystem(dir); return async () => { inner(a, "persistAlerts"); await a.flush(); }; }],
  ] as const)("%s: kept beside the new file, once", async (name, limit, open) => {
    const file = `.claude/monitoring/${name}.json`;
    for (const content of [big(JSON.stringify({ [name]: [] }), limit), "{ broken"]) {
      put(file, content);
      const save = open();
      await save();
      const kept = fs.readdirSync(p(".claude/monitoring")).filter((f) => f.startsWith(`${name}.json.unreadable-`));
      expect(kept).toHaveLength(1);
      expect(fs.readFileSync(p(`.claude/monitoring/${kept[0]}`), "utf-8") === content).toBe(true);
      expect(JSON.parse(fs.readFileSync(p(file), "utf-8"))).toHaveProperty(name);
      await save(); // the same store again, then a new one
      await open()();
      expect(fs.readdirSync(p(".claude/monitoring"))).toHaveLength(2);
      fs.rmSync(p(`.claude/monitoring/${kept[0]}`));
    }
  }, 30_000);

  it("VISION.md stays as it is, and a missing one is still created", async () => {
    const content = big("---\nversion: 1\n---\n\n## Mission\nOurs\n", MAX_PROJECT_READ_BYTES);
    put(".claude/VISION.md", content);
    const service = vision();
    await service.initialize();
    // A partial update would drop what the file holds besides it.
    const update = { mission: "New", goals: ["g"] };
    expect((await service.updateVision(update)).isErr()).toBe(true);
    expect((await service.saveVision({ ...update, constraints: [], successMetrics: [], timeframe: "" } as never)).isErr()).toBe(true);
    expect(fs.statSync(p(".claude/VISION.md")).size).toBe(content.length);

    // Made smaller again, it is loaded first and the update goes on top.
    put(".claude/VISION.md", content.trimEnd() + "\n\n## Constraints\n- Keep this\n");
    expect((await service.updateVision(update)).isOk()).toBe(true);
    const saved = fs.readFileSync(p(".claude/VISION.md"), "utf-8");
    expect(saved).toContain("New");
    expect(saved).toContain("Keep this");
    await service.dispose();

    fs.rmSync(p(".claude/VISION.md"));
    await vision().initialize();
    expect(fs.readFileSync(p(".claude/VISION.md"), "utf-8")).toContain("## Mission");
  }, 30_000);

  it("VISION.md that appears while the default is being made is kept and used", async () => {
    const service = vision();
    const theirs = "---\nversion: 1\n---\n\n## Mission\nTheirs\n";
    const load = service.loadCanonicalVision.bind(service);
    vi.spyOn(service, "loadCanonicalVision").mockImplementationOnce(async () => {
      const result = await load();
      put(".claude/VISION.md", theirs);
      return result;
    });
    await service.initialize();
    expect(fs.readFileSync(p(".claude/VISION.md"), "utf-8")).toBe(theirs);
    expect(service.getVision().unwrap().mission).toContain("Theirs");
  });
});

describe("npm ls, which reads the project's files itself", () => {
  it.runIf(process.platform === "linux")("does not block the server, and is stopped when it waits on a pipe", async () => {
    put("package.json", pkg({ dependencies: { waits: "1.0.0" } }));
    fs.mkdirSync(p("node_modules/waits"), { recursive: true });
    execFileSync("mkfifo", [p("node_modules/waits/package.json")]);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 50);
    const started = Date.now();
    const found = await inner<{ name: string }[]>(new ComplianceService(dir, 2_000), "scanDependencies");
    clearInterval(timer);
    expect(found.map((d) => d.name)).toEqual(["waits"]);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(ticks).toBeGreaterThan(5);
  }, 30_000);
});
