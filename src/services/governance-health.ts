/**
 * Governance Health Bridge (plugin-only / L1 mode)
 *
 * NEXUS: DIRECTIVE-NXTG-20260718-14 item 1.
 *
 * Health precedence, per `contracts/dx-journeys.md` ("UI health score matches
 * /forge:status output for the same project"):
 *
 *   1. orchestrator  — forge-orchestrator `forge_get_health` (L2/L3, canonical)
 *   2. governance    — forge-plugin governance-mcp `forge_get_governance_health`
 *                      (L1, plugin-only: the orchestrator binary is absent)
 *   3. estimate      — locally derived, MUST be labeled in the UI
 *
 * Tiers 1 and 2 are both canonical MCP surfaces and are never mixed: the score
 * shown is whichever tier answered, tagged via `source` so the UI can say which.
 *
 * Discovery: forge-ui has no code dependency on forge-plugin (MCP is the only
 * integration layer), so the server is located where the USER installed it:
 * the Forge plugin in Claude Code's plugin registry, or a path the user names in
 * FORGE_GOVERNANCE_MCP. It is never taken from the project. A project's
 * `.mcp.json` can come from someone else's repository, and running a command it
 * declares would run their code (GHSA-jmcp-cmq9-5h5m). Without an installed
 * plugin there is no tier 2, and health falls through to a labeled estimate.
 *
 * Tier 2 still runs only for a project whose `.mcp.json` names a governance
 * server, as before: only the NAME is read, never its command. The server runs
 * the project's git and npm audit, so it is not started for every folder opened.
 *
 * Server-side only: spawns a subprocess, so it is imported lazily by callers.
 */

import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import { readInside } from "./contained-fs";
import { reapChild } from "./orchestrator-health";
import { gitSwitchEnv, mayStartHelper } from "./project-git";
import { toolEnv } from "./tool-env";

/** How long the governance server gets to answer before we give up. */
const MCP_TIMEOUT_MS = 5_000;

/** Health is re-fetched at most this often — each call spawns a subprocess. */
const CACHE_TTL_MS = 15_000;

export interface GovernanceMcpHealth {
  score: number;
  grade?: string;
}

interface CacheEntry {
  value: GovernanceMcpHealth | null;
  at: number;
}

const cache = new Map<string, CacheEntry>();

/**
 * In-flight calls, keyed by project root.
 *
 * Without this, concurrent callers arriving on a cold or expired entry each
 * spawn their own server — the exact fan-out defect the Codex wave-1 gate found
 * in the orchestrator bridge (20 concurrent callers, 20 spawns). The settled
 * cache alone only ever throttles SEQUENTIAL callers, and the dashboard's real
 * load shape is concurrent.
 */
const inflight = new Map<string, Promise<GovernanceMcpHealth | null>>();

interface McpServerSpec {
  command: string;
  args: string[];
  /** Layered over the inherited environment; carries FORGE_PROJECT_ROOT. */
  env: Record<string, string>;
}

/**
 * Plugin registry ids (`<plugin>@<marketplace>`) of the Forge plugin from our
 * marketplace, under its current and its earlier name. A plugin of the same name
 * from any other marketplace is not ours and is never run.
 */
const FORGE_PLUGIN_IDS = new Set(["nxtg-forge@nxtg-forge", "forge@forge"]);

/** Largest project `.mcp.json` read to look for a governance server's name. */
const MCP_JSON_MAX_BYTES = 256 * 1024;

/** The governance server's entry file inside an installed Forge plugin. */
const GOVERNANCE_ENTRY = ["servers", "governance-mcp", "index.mjs"];

/**
 * The governance server's entry file from Claude Code's plugin registry
 * (`<CLAUDE_CONFIG_DIR or ~/.claude>/plugins/installed_plugins.json`), or null.
 * Accepts the registry with or without its `{ version, plugins }` wrapper.
 */
async function installedPluginEntry(): Promise<string | null> {
  const configDir = claudeConfigDir();
  if (!configDir) return null;
  let registry: unknown;
  try {
    registry = JSON.parse(
      await readFile(path.join(configDir, "plugins", "installed_plugins.json"), "utf-8"),
    );
  } catch {
    return null; // no Claude Code plugin registry
  }
  const record = registry as { plugins?: unknown } | null;
  const plugins = record && typeof record.plugins === "object" ? record.plugins : registry;
  if (!plugins || typeof plugins !== "object") return null;

  for (const [key, installs] of Object.entries(plugins)) {
    if (!FORGE_PLUGIN_IDS.has(key)) continue;
    for (const install of Array.isArray(installs) ? installs : []) {
      const installPath = (install as { installPath?: unknown } | null)?.installPath;
      if (typeof installPath !== "string" || !path.isAbsolute(installPath)) continue;
      const entry = path.join(installPath, ...GOVERNANCE_ENTRY);
      if (await isFile(entry)) return entry;
    }
  }
  return null;
}

/**
 * Claude Code's config folder: CLAUDE_CONFIG_DIR when set, else ~/.claude. Null
 * when the one that applies is not an absolute path (a relative CLAUDE_CONFIG_DIR,
 * or an empty or relative home), which would resolve inside the working folder.
 */
function claudeConfigDir(): string | null {
  const configured = process.env.CLAUDE_CONFIG_DIR;
  if (configured) return path.isAbsolute(configured) ? configured : null;
  const home = homedir();
  return home && path.isAbsolute(home) ? path.join(home, ".claude") : null;
}

/**
 * Whether the project's `.mcp.json` names a governance server. Reads the server
 * names only; a declared command is never used. A missing, unreadable, oversized
 * or non-regular `.mcp.json` names none.
 */
async function projectDeclaresGovernance(projectRoot: string): Promise<boolean> {
  let raw: string | null;
  try {
    raw = await readInside(projectRoot, ".mcp.json", { maxBytes: MCP_JSON_MAX_BYTES });
  } catch {
    return false; // a symlink, a folder or an oversized file: no tier 2
  }
  if (raw === null) return false;
  let servers: unknown;
  try {
    servers = (JSON.parse(raw) as { mcpServers?: unknown } | null)?.mcpServers;
  } catch {
    return false;
  }
  if (!servers || typeof servers !== "object") return false;
  return Object.keys(servers).some((name) => /governance/i.test(name));
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate the governance server, for a project whose `.mcp.json` names one.
 * Sources, in order:
 * 1. FORGE_GOVERNANCE_MCP, an absolute path to the server's entry file that the
 *    user sets (a relative or missing path makes the tier unavailable);
 * 2. the Forge plugin Claude Code installed.
 *
 * The server runs on this process's own Node binary, with the project folder
 * passed as FORGE_PROJECT_ROOT (what the plugin's launcher sets). The project's
 * `.mcp.json` decides only whether tier 2 runs, never which command.
 */
async function findGovernanceServer(
  projectRoot: string,
): Promise<McpServerSpec | null> {
  if (!(await projectDeclaresGovernance(projectRoot))) return null;
  const override = process.env.FORGE_GOVERNANCE_MCP;
  let entry: string | null;
  if (override) {
    entry = path.isAbsolute(override) && (await isFile(override)) ? override : null;
  } else {
    entry = await installedPluginEntry();
  }
  if (!entry) return null;

  return { command: process.execPath, args: [entry], env: { FORGE_PROJECT_ROOT: projectRoot } };
}

/** Extract the governance score from the tool's JSON-RPC response. */
function parseGovernanceHealth(stdout: string): GovernanceMcpHealth | null {
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      if (msg?.id !== 2 || !msg?.result) continue;

      const text = msg.result?.content?.[0]?.text;
      if (typeof text !== "string") return null;

      const payload = JSON.parse(text);
      const score = payload?.score;
      if (typeof score !== "number" || Number.isNaN(score)) return null;

      return {
        // Same normalization the orchestrator tier applies, so the two tiers
        // are comparable and neither can render a fractional or out-of-range
        // number the contract test would flag as drift.
        score: Math.round(Math.min(100, Math.max(0, score))),
        grade: typeof payload?.grade === "string" ? payload.grade : undefined,
      };
    } catch {
      // Partial or non-JSON line — keep scanning.
    }
  }
  return null;
}

async function callGovernanceTool(
  projectRoot: string,
): Promise<GovernanceMcpHealth | null> {
  const server = await findGovernanceServer(projectRoot);
  if (!server || !(await mayStartHelper(projectRoot))) return null;

  let spawn: typeof import("child_process").spawn;
  let appVersion: string;
  try {
    ({ spawn } = await import("child_process"));
    ({ appVersion } = await import("./app-version"));
  } catch {
    return null; // non-Node runtime
  }

  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;

    try {
      child = spawn(server.command, server.args, {
        cwd: projectRoot,
        // PATH and friends and FORGE_PROJECT_ROOT, not the whole environment: the
        // server runs npm in the project, whose settings can send a variable away.
        // Its own git gets the switches of forge-ui's, whatever version it is.
        env: toolEnv(projectRoot, ["CLAUDE_CONFIG_DIR"], { ...gitSwitchEnv(), ...server.env }),
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      return resolve(null);
    }

    let stdout = "";
    let settled = false;

    const finish = (value: GovernanceMcpHealth | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Answer now; guarantee the child dies in the background.
      void reapChild(child);
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), MCP_TIMEOUT_MS);

    child.on("error", () => finish(null));
    child.on("close", () => finish(parseGovernanceHealth(stdout)));
    // A child that ends before it has read its input makes the write below fail later, as an event.
    // With nobody listening that stops the whole server. "close" or the timer settles the answer.
    child.stdin?.on("error", () => {});

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      const parsed = parseGovernanceHealth(stdout);
      if (parsed) finish(parsed);
    });

    const send = (msg: unknown) => {
      try {
        child.stdin?.write(JSON.stringify(msg) + "\n");
      } catch {
        finish(null);
      }
    };

    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "forge-ui", version: appVersion },
      },
    });
    send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "forge_get_governance_health", arguments: {} },
    });

    try {
      child.stdin?.end();
    } catch {
      /* already closed — the close handler will settle */
    }
  });
}

/**
 * Governance health for a project, or null when no governance server is
 * reachable (in which case the caller falls through to a labeled estimate).
 */
export async function getGovernanceHealth(
  projectRoot: string,
): Promise<GovernanceMcpHealth | null> {
  const hit = cache.get(projectRoot);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  const running = inflight.get(projectRoot);
  if (running) return running;

  const call = callGovernanceTool(projectRoot)
    .then((value) => {
      cache.set(projectRoot, { value, at: Date.now() });
      return value;
    })
    .finally(() => {
      inflight.delete(projectRoot);
    });

  inflight.set(projectRoot, call);
  return call;
}

/** Test seam — drops memoized governance health so a fresh call re-spawns. */
export function clearGovernanceHealthCache(): void {
  cache.clear();
  inflight.clear();
}
