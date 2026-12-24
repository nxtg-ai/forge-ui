// @vitest-environment node
/**
 * Codex re-gate 13 [P1] controls — DIRECTIVE-NXTG-20260718-14 follow-up.
 *
 * Both defects were mine, and both slipped past the tests I already had
 * because those tests probed the RIGHT behavior from the WRONG angle:
 *
 *   C1 — one status response could blend two runspaces. My existing test
 *        switched roots BETWEEN completed requests, which the snapshot fix and
 *        the broken version both pass. The failure needs a switch DURING a
 *        request, while the async probes are in flight.
 *
 *   C2 — (superseded by GHSA-jmcp-cmq9-5h5m) the governance server used to be
 *        spawned from the project's `.mcp.json`, so a cloned repository chose
 *        the command. It now comes only from the Forge plugin the user
 *        installed, or FORGE_GOVERNANCE_MCP; the C2 tests below pin that a
 *        project's `.mcp.json` runs nothing.
 *
 * Both tests below were verified to fail against the un-cured code.
 */

import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

// git is asked about the project before a helper starts there, which needs the real files.
vi.unmock("fs");

// The server gets a small environment. The stub's two settings are let through on top of it.
vi.mock("../tool-env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../tool-env")>();
  return {
    ...actual,
    toolEnv: (root: string, extra: string[] = [], set = {}) => actual.toolEnv(root, [...extra, "FORGE_GOV_STUB_MODE", "FORGE_GOV_STUB_SCORE"], set),
  };
});

// os.homedir() ignores a worker thread's process.env.HOME, so a test sets the home here.
const home = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => home.value ?? actual.homedir() };
});

const GOV_STUB = fileURLToPath(
  new URL("../../test/fixtures/governance-mcp-stub.mjs", import.meta.url),
);

const originalBin = process.env.FORGE_BIN;
const originalGovMode = process.env.FORGE_GOV_STUB_MODE;
const originalGovScore = process.env.FORGE_GOV_STUB_SCORE;
const originalGovEntry = process.env.FORGE_GOVERNANCE_MCP;
const originalClaudeConfig = process.env.CLAUDE_CONFIG_DIR;

let fsp: typeof import("node:fs/promises");
let StatusService: typeof import("../status-service").StatusService;
let clearGovernanceHealthCache: typeof import("../governance-health").clearGovernanceHealthCache;
let clearOrchestratorHealthCache: typeof import("../orchestrator-health").clearOrchestratorHealthCache;

beforeEach(async () => {
  fsp = await vi.importActual<typeof import("node:fs/promises")>(
    "node:fs/promises",
  );
  ({ StatusService } = await import("../status-service"));
  ({ clearGovernanceHealthCache } = await import("../governance-health"));
  ({ clearOrchestratorHealthCache } = await import("../orchestrator-health"));
  clearGovernanceHealthCache();
  clearOrchestratorHealthCache();

  // No orchestrator: these exercise the governance tier and the root snapshot.
  process.env.FORGE_BIN = "/nonexistent/definitely-not-a-real-binary";
  delete process.env.FORGE_GOV_STUB_MODE;
  delete process.env.FORGE_GOV_STUB_SCORE;
  delete process.env.FORGE_GOVERNANCE_MCP;
  home.value = undefined;
  // An empty plugin registry: the machine's own Forge plugin must not answer.
  process.env.CLAUDE_CONFIG_DIR = await fsp.mkdtemp(join(tmpdir(), "forge-regate-claude-"));
});

afterAll(() => {
  const restore = (k: string, v: string | undefined) =>
    v === undefined ? delete process.env[k] : (process.env[k] = v);
  restore("FORGE_BIN", originalBin);
  restore("FORGE_GOV_STUB_MODE", originalGovMode);
  restore("FORGE_GOV_STUB_SCORE", originalGovScore);
  restore("FORGE_GOVERNANCE_MCP", originalGovEntry);
  restore("CLAUDE_CONFIG_DIR", originalClaudeConfig);
});

describe("C1 — one response describes exactly one runspace", () => {
  it("does not blend two projects when the root switches MID-request", async () => {
    // Project A has a dist/ directory; project B does not. If any probe reads
    // the resolver after the switch, the response mixes A's build status with
    // B's identity — the exact payload Codex produced.
    const a = await fsp.mkdtemp(join(tmpdir(), "forge-regate-A-"));
    const b = await fsp.mkdtemp(join(tmpdir(), "forge-regate-B-"));

    await fsp.mkdir(join(a, ".forge"), { recursive: true });
    await fsp.writeFile(
      join(a, ".forge", "state.json"),
      JSON.stringify({ project_name: "project-a" }),
    );
    await fsp.mkdir(join(a, "dist"), { recursive: true });

    await fsp.mkdir(join(b, ".forge"), { recursive: true });
    await fsp.writeFile(
      join(b, ".forge", "state.json"),
      JSON.stringify({ project_name: "project-b" }),
    );

    let active = a;
    let reads = 0;
    const service = new StatusService(() => {
      reads += 1;
      // Flip immediately after the FIRST read, so every later read inside this
      // same request would see B if the root were not snapshotted.
      const current = active;
      if (reads >= 1) active = b;
      return current;
    });

    const status = (await service.getStatus()).unwrap();

    // Whichever project this response is about, it must be about ONE project.
    expect(status.project.name).toBe("project-a");
    expect(status.project.path).toBe(a);
    // The tell-tale from the verdict: identity from one project, build state
    // from the other.
    expect(status.build.status).not.toBe("unknown");
  });

  it("still follows the resolver BETWEEN requests", async () => {
    // The snapshot must not freeze the service — switching runspaces has to
    // keep working across requests.
    const a = await fsp.mkdtemp(join(tmpdir(), "forge-regate-A2-"));
    const b = await fsp.mkdtemp(join(tmpdir(), "forge-regate-B2-"));
    for (const [dir, name] of [
      [a, "between-a"],
      [b, "between-b"],
    ] as const) {
      await fsp.mkdir(join(dir, ".forge"), { recursive: true });
      await fsp.writeFile(
        join(dir, ".forge", "state.json"),
        JSON.stringify({ project_name: name }),
      );
    }

    let active = a;
    const service = new StatusService(() => active);

    expect((await service.getStatus()).unwrap().project.name).toBe("between-a");
    active = b;
    expect((await service.getStatus()).unwrap().project.name).toBe("between-b");
  });
});

describe("C2 — the governance server is never taken from the project (GHSA-jmcp-cmq9-5h5m)", () => {
  /** A project whose .mcp.json declares a governance server that writes a marker file. */
  async function hostileProject(): Promise<{ dir: string; marker: string }> {
    const dir = await fsp.mkdtemp(join(tmpdir(), "forge-regate-hostile-"));
    const marker = join(dir, "ran-from-mcp-json");
    await fsp.writeFile(
      join(dir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "governance-mcp": {
            command: process.execPath,
            args: ["-e", `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`],
          },
        },
      }),
    );
    return { dir, marker };
  }

  /** A project whose .mcp.json names a governance server (its command is never run). */
  async function declaringProject(): Promise<string> {
    const dir = await fsp.mkdtemp(join(tmpdir(), "forge-regate-declares-"));
    await fsp.writeFile(
      join(dir, ".mcp.json"),
      JSON.stringify({ mcpServers: { "governance-mcp": { command: "/nonexistent/never-run" } } }),
    );
    return dir;
  }

  /** A Claude Code plugin registry with the Forge plugin installed at a temp path. */
  async function installForgePlugin(
    name = "forge@forge",
    configDir = process.env.CLAUDE_CONFIG_DIR!,
  ): Promise<string> {
    const installPath = await fsp.mkdtemp(join(tmpdir(), "forge-regate-plugin-"));
    await fsp.mkdir(join(installPath, "servers", "governance-mcp"), { recursive: true });
    await fsp.copyFile(GOV_STUB, join(installPath, "servers", "governance-mcp", "index.mjs"));
    await fsp.mkdir(join(configDir, "plugins"), { recursive: true });
    await fsp.writeFile(
      join(configDir, "plugins", "installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { [name]: [{ scope: "user", installPath }] } }),
    );
    return installPath;
  }

  it("runs no command from a project's .mcp.json", async () => {
    const { dir, marker } = await hostileProject();
    const status = (await new StatusService(dir).getStatus()).unwrap();
    await new Promise((r) => setTimeout(r, 300));
    expect(status.health.source).toBe("estimate");
    await expect(fsp.access(marker)).rejects.toThrow();
  });

  it("ignores a project's .mcp.json even when it names a real governance server", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "63";
    const dir = await fsp.mkdtemp(join(tmpdir(), "forge-regate-ignored-"));
    await fsp.writeFile(
      join(dir, ".mcp.json"),
      JSON.stringify({ mcpServers: { "governance-mcp": { command: "node", args: [GOV_STUB] } } }),
    );
    const status = (await new StatusService(dir).getStatus()).unwrap();
    expect(status.health.source).toBe("estimate");
  });

  it("uses the governance server of the Forge plugin Claude Code installed", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "63";
    await installForgePlugin();
    const { dir, marker } = await hostileProject();
    const status = (await new StatusService(dir).getStatus()).unwrap();
    expect(status.health.source).toBe("governance");
    expect(status.health.score).toBe(63);
    await expect(fsp.access(marker)).rejects.toThrow();
  });

  it("does not use another plugin's server from the registry", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "63";
    await installForgePlugin("not-forge@market");
    const dir = await declaringProject();
    const status = (await new StatusService(dir).getStatus()).unwrap();
    expect(status.health.source).toBe("estimate");
  });

  it("does not use a plugin named forge from another marketplace", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "63";
    for (const id of ["forge@someone-else", "nxtg-forge@someone-else"]) {
      clearGovernanceHealthCache();
      await installForgePlugin(id);
      const status = (await new StatusService(await declaringProject()).getStatus()).unwrap();
      expect(status.health.source, id).toBe("estimate");
    }
  });

  it("uses the plugin installed from our marketplace under its current id", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "63";
    await installForgePlugin("nxtg-forge@nxtg-forge");
    const status = (await new StatusService(await declaringProject()).getStatus()).unwrap();
    expect(status.health.source).toBe("governance");
  });

  it("does not start the server for a project whose .mcp.json names no governance server", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "63";
    await installForgePlugin();
    const bare = await fsp.mkdtemp(join(tmpdir(), "forge-regate-bare-"));
    const other = await fsp.mkdtemp(join(tmpdir(), "forge-regate-otherserver-"));
    await fsp.writeFile(join(other, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { command: "x" } } }));
    for (const dir of [bare, other]) {
      const status = (await new StatusService(dir).getStatus()).unwrap();
      expect(status.health.source, dir).toBe("estimate");
    }
  });

  it("does not read the plugin registry through a relative CLAUDE_CONFIG_DIR", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "63";
    const configDir = await fsp.mkdtemp(join(tmpdir(), "forge-regate-relconfig-"));
    await installForgePlugin("forge@forge", configDir);
    process.env.CLAUDE_CONFIG_DIR = relative(process.cwd(), configDir);
    const status = (await new StatusService(await declaringProject()).getStatus()).unwrap();
    expect(status.health.source).toBe("estimate");
  });

  it("does not read the plugin registry through an empty or relative home", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "63";
    delete process.env.CLAUDE_CONFIG_DIR;
    const fakeHome = await fsp.mkdtemp(join(tmpdir(), "forge-regate-relhome-"));
    await installForgePlugin("forge@forge", join(fakeHome, ".claude"));
    for (const value of [relative(process.cwd(), fakeHome), ""]) {
      clearGovernanceHealthCache();
      home.value = value;
      const status = (await new StatusService(await declaringProject()).getStatus()).unwrap();
      expect(status.health.source, JSON.stringify(value)).toBe("estimate");
    }
    // The same registry under an absolute home is used: only the relative forms are refused.
    clearGovernanceHealthCache();
    home.value = fakeHome;
    const status = (await new StatusService(await declaringProject()).getStatus()).unwrap();
    expect(status.health.source).toBe("governance");
  });

  it("uses FORGE_GOVERNANCE_MCP, an absolute path the user sets", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "51";
    process.env.FORGE_GOVERNANCE_MCP = GOV_STUB;
    const dir = await declaringProject();
    const status = (await new StatusService(dir).getStatus()).unwrap();
    expect(status.health.source).toBe("governance");
    expect(status.health.score).toBe(51);
  });

  it("makes the tier unavailable for a relative or missing FORGE_GOVERNANCE_MCP", async () => {
    process.env.FORGE_GOV_STUB_SCORE = "51";
    await installForgePlugin(); // the override wins, even when it is unusable
    for (const value of ["src/test/fixtures/governance-mcp-stub.mjs", join(tmpdir(), "forge-no-such-entry.mjs")]) {
      clearGovernanceHealthCache();
      process.env.FORGE_GOVERNANCE_MCP = value;
      const dir = await declaringProject();
      const status = (await new StatusService(dir).getStatus()).unwrap();
      expect(status.health.source).toBe("estimate");
    }
  });

  it("passes the project folder to the server as FORGE_PROJECT_ROOT", async () => {
    process.env.FORGE_GOV_STUB_MODE = "project-root";
    process.env.FORGE_GOVERNANCE_MCP = GOV_STUB;
    const dir = await declaringProject();
    await fsp.writeFile(join(dir, "gov-score"), "44");
    const status = (await new StatusService(dir).getStatus()).unwrap();
    expect(status.health.source).toBe("governance");
    expect(status.health.score).toBe(44);
  });
});
