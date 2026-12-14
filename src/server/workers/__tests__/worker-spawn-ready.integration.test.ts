// @vitest-environment node
/**
 * A worker forked with the Node backend's spawn config reaches `ready` when the server runs in a
 * project folder outside forge-ui (#125, #127).
 *
 * Two bugs on this path were hidden behind the `__dirname` crash: getSpawnConfig() returned
 * `.../worker-process` without `.js`, so the dev path (`.js` -> `.ts`) never existed, and the
 * dev fork loaded `tsx` by bare name, which resolves from the worker's working folder (the
 * user's project), not from forge-ui. Every worker then exited at once and the pool respawned
 * it in a loop.
 *
 * NEXUS: PRM-NXTG-20261207-15 (wbs 1.16.9.9).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
vi.unmock("fs/promises");
vi.unmock("node:fs/promises");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { NodeWorkerBackend, ClaudeCodeBackend } from "../../../adapters/backend";
import { AgentWorker } from "../AgentWorker";
import { DEFAULT_RESOURCE_LIMITS } from "../types";

let project: string | undefined;

/** A folder with no node_modules in it or above it, like a user's project; os.tmpdir() can have one. */
function foreignBase(): string {
  const clean = (dir: string): boolean => {
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, "node_modules"))) return false;
      if (path.dirname(d) === d) return true;
    }
  };
  const base = [os.tmpdir(), os.homedir()].find(clean);
  if (!base) throw new Error("no folder without a node_modules above it");
  return base;
}
let worker: AgentWorker | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await worker?.terminate().catch(() => undefined);
  worker = undefined;
  if (project) fs.rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  project = undefined;
});

describe("worker spawn path (#125)", () => {
  it.each([
    ["node-worker", new NodeWorkerBackend()],
    ["claude-code", new ClaudeCodeBackend()],
  ])("%s spawn config names a worker script that exists, built or in source", (_name, backend) => {
    const { command } = backend.getSpawnConfig();
    expect(command.endsWith("worker-process.js"), command).toBe(true);
    // AgentWorker forks the .js when it exists (built server), else the .ts beside it (dev).
    expect(fs.existsSync(command) || fs.existsSync(command.replace(/\.js$/, ".ts")), command).toBe(true);
  });

  it("forks a worker that reaches ready from a project folder outside forge-ui", async () => {
    project = fs.mkdtempSync(path.join(foreignBase(), ".forge-worker-project-"));
    vi.spyOn(process, "cwd").mockReturnValue(project);
    worker = new AgentWorker("spawn-ready-test", { ...DEFAULT_RESOURCE_LIMITS, timeoutMs: 20_000 }, new NodeWorkerBackend().getSpawnConfig());
    await expect(worker.spawn()).resolves.toBeUndefined();
  }, 30_000);
});
