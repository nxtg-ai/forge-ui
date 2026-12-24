// @vitest-environment node
/**
 * A helper that ends before it has read its input must cost one answer, not the
 * dashboard server: the orchestrator, the governance server, claude.
 *
 * The write to such a child fails with EPIPE, as an event on its stdin. Without
 * a listener that is an uncaught exception, which ends the process.
 *
 * NEXUS: GoPMO 1.18.7.7.13, 1.18.7.7.14.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.unmock("fs");

// The real spawn, but it returns only once the child is gone: the order that is otherwise a race.
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("child_process")>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const child = actual.spawn(...args);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
      return child;
    },
  };
});

let folder: string;
const uncaught: NodeJS.ErrnoException[] = [];
const collect = (error: Error) => void uncaught.push(error);
let others: NodeJS.UncaughtExceptionListener[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-early-exit-"));
  uncaught.length = 0;
  others = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", collect);
});

afterEach(() => {
  process.off("uncaughtException", collect);
  for (const listener of others) process.on("uncaughtException", listener);
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

describe("a helper that exits at once", () => {
  it("does not stop the server when it is the orchestrator", async () => {
    const binary = join(folder, "forge");
    writeFileSync(binary, "#!/usr/bin/env node\nprocess.exit(1);\n", { mode: 0o755 });
    vi.stubEnv("FORGE_BIN", binary);
    const { clearOrchestratorHealthCache, getOrchestratorHealth } = await import("../orchestrator-health");
    clearOrchestratorHealthCache();

    expect(await getOrchestratorHealth(folder)).toBeNull();
    expect(uncaught.map((error) => error.code)).toEqual([]);
  });

  it("does not stop the server when it is the governance server", async () => {
    const entry = join(folder, "index.mjs");
    writeFileSync(entry, "process.exit(1);\n");
    writeFileSync(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { "governance-mcp": { command: "never-run" } } }));
    vi.stubEnv("FORGE_GOVERNANCE_MCP", entry);
    const { clearGovernanceHealthCache, getGovernanceHealth } = await import("../governance-health");
    clearGovernanceHealthCache();

    expect(await getGovernanceHealth(folder)).toBeNull();
    expect(uncaught.map((error) => error.code)).toEqual([]);
  });

  it("does not stop the server when it is claude", async () => {
    writeFileSync(join(folder, "claude"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${folder}:${process.env.PATH}`);
    const { MCPSuggestionEngine } = await import("../../orchestration/mcp-suggestion-engine");
    const vision = { mission: "m", goals: [], techStack: {}, features: [], integrations: [] };

    await expect(new MCPSuggestionEngine().suggestMCPs(vision)).rejects.toThrow(/claude exited with code 3/);
    expect(uncaught.map((error) => error.code)).toEqual([]);
  });
});
