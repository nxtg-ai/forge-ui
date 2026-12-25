import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock child_process (CJS needs default + named exports sharing same ref)
const mockExecSync = vi.hoisted(() => vi.fn());
vi.mock("child_process", () => ({
  execSync: mockExecSync,
  default: { execSync: mockExecSync },
}));

// Mock fs (CJS needs default + named exports)
const mockStatSync = vi.hoisted(() => vi.fn(() => { throw new Error("not found"); }));
vi.mock("fs", () => ({
  statSync: mockStatSync,
  default: { statSync: mockStatSync },
}));

import { chosenPoolBackend, detectBackend } from "../backend-detector";

// NEXUS: GoPMO 1.18.7.7.23. The worker pool is off for everybody until it is switched on on purpose.
describe("chosenPoolBackend", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["nothing is installed", "", {}],
    ["Codex is installed", "codex", {}],
    ["Gemini is installed", "gemini", {}],
    ["Claude Code runs", "", { CLAUDE_CODE: "1" }],
    ["FORGE_BACKEND is empty", "codex", { FORGE_BACKEND: "" }],
    ["FORGE_BACKEND names nothing we know", "codex", { FORGE_BACKEND: "yes" }],
    ["FORGE_BACKEND names a part of every object", "codex", { FORGE_BACKEND: "constructor" }],
    ["FORGE_BACKEND is claude-code", "codex", { FORGE_BACKEND: "claude-code" }],
  ])("is none when %s", async (_when, installed, env) => {
    for (const name of ["FORGE_BACKEND", "CLAUDE_CODE", "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS"]) vi.stubEnv(name, undefined);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    mockExecSync.mockImplementation((command: string) => {
      if (installed && command === `which ${installed}`) return `/usr/bin/${installed}\n`;
      throw new Error("not found");
    });
    expect(await chosenPoolBackend()).toBeNull();
  });

  it.each(["node-worker", "codex", "gemini"])("is %s when FORGE_BACKEND says so, also beside Claude Code", async (name) => {
    vi.stubEnv("FORGE_BACKEND", name);
    vi.stubEnv("CLAUDE_CODE", "1");
    expect((await chosenPoolBackend())?.name).toBe(name);
  });
});

describe("detectBackend", () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    mockExecSync.mockReset();
    // Default: nothing found
    mockExecSync.mockImplementation(() => { throw new Error("not found"); });
  });

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it("returns NodeWorkerBackend as fallback", async () => {
    delete process.env.FORGE_BACKEND;
    delete process.env.CLAUDE_CODE;
    delete process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;
    const backend = await detectBackend();
    expect(backend.name).toBe("node-worker");
  });

  it("respects FORGE_BACKEND=node-worker override", async () => {
    process.env.FORGE_BACKEND = "node-worker";
    const backend = await detectBackend();
    expect(backend.name).toBe("node-worker");
  });

  it("respects FORGE_BACKEND=codex override", async () => {
    process.env.FORGE_BACKEND = "codex";
    const backend = await detectBackend();
    expect(backend.name).toBe("codex");
  });

  it("respects FORGE_BACKEND=gemini override", async () => {
    process.env.FORGE_BACKEND = "gemini";
    const backend = await detectBackend();
    expect(backend.name).toBe("gemini");
  });

  it("detects Claude Code via CLAUDE_CODE env", async () => {
    delete process.env.FORGE_BACKEND;
    process.env.CLAUDE_CODE = "1";
    const backend = await detectBackend();
    expect(backend.name).toBe("claude-code");
  });

  it("FORGE_BACKEND overrides Claude Code detection", async () => {
    process.env.FORGE_BACKEND = "node-worker";
    process.env.CLAUDE_CODE = "1";
    const backend = await detectBackend();
    expect(backend.name).toBe("node-worker");
  });

  it("falls back to auto-detect for unknown FORGE_BACKEND value", async () => {
    process.env.FORGE_BACKEND = "nonexistent-backend";
    delete process.env.CLAUDE_CODE;
    delete process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;
    const backend = await detectBackend();
    // Should fall through to node-worker (nothing else available)
    expect(backend.name).toBe("node-worker");
  });

  it("detects Claude Code via CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS env", async () => {
    delete process.env.FORGE_BACKEND;
    delete process.env.CLAUDE_CODE;
    process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = "1";
    const backend = await detectBackend();
    expect(backend.name).toBe("claude-code");
  });

  it("detects Codex when codex CLI is available", async () => {
    delete process.env.FORGE_BACKEND;
    delete process.env.CLAUDE_CODE;
    delete process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd === "which codex") return "/usr/bin/codex\n";
      throw new Error("not found");
    });
    const backend = await detectBackend();
    expect(backend.name).toBe("codex");
  });

  it("detects Gemini when gemini CLI is available but codex is not", async () => {
    delete process.env.FORGE_BACKEND;
    delete process.env.CLAUDE_CODE;
    delete process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;
    mockExecSync.mockImplementation((cmd: string) => {
      if (cmd === "which gemini") return "/usr/bin/gemini\n";
      throw new Error("not found");
    });
    const backend = await detectBackend();
    expect(backend.name).toBe("gemini");
  });
});
