/**
 * Forge Status Service
 * Gathers comprehensive project state for /frg-status command
 */

import { isSampleConstitution, writtenConfidence } from "../core/sample-texts";
import * as fs from "fs/promises";
import * as path from "path";
import { readCapped } from "./contained-fs";
import { objectsIn } from "../utils/workstreams";
import { GitNotMeasuredError, projectGit, projectGitStatus } from "./project-git";
import { Result } from "../utils/result";
import type { GovernanceState } from "../types/governance.types";
import {
  getOrchestratorHealth,
  type OrchestratorFinding,
} from "./orchestrator-health";

/**
 * Turn orchestrator findings into a factor breakdown for the UI.
 *
 * Severities are counted per category rather than re-weighted — the score
 * itself is the orchestrator's, and inventing weights here would reintroduce
 * the local-fabrication problem this replaces.
 */
function summarizeFindings(
  findings: OrchestratorFinding[],
): { label: string; value: number; max: number }[] {
  const byCategory = new Map<string, number>();
  for (const f of findings) {
    byCategory.set(f.category, (byCategory.get(f.category) ?? 0) + 1);
  }
  const total = findings.length;
  return [...byCategory.entries()].map(([label, count]) => ({
    label: `${label} findings`,
    value: count,
    max: total,
  }));
}

export interface GitStatus {
  branch: string;
  ahead: number;
  behind: number;
  staged: number;
  modified: number;
  untracked: number;
  hasUncommitted: boolean;
  /** Whether git was read here at all, and whether the branch follows one of a remote. */
  measured: boolean;
  followsRemote: boolean;
  /** Set when git was not run in this project, and why. The counts are 0 then. */
  notMeasured?: string;
}

export interface TestCoverage {
  lines: number;
  statements: number;
  functions: number;
  branches: number;
  passing: number;
  total: number;
}

export interface BuildStatus {
  status: "ok" | "error" | "unknown";
  lastBuild?: string;
  errors?: string[];
}

export interface GovernanceHealth {
  status: "active" | "blocked" | "pending" | "unknown";
  /** Null when the project has recorded none. */
  confidence: number | null;
  workstreamsActive: number;
  workstreamsBlocked: number;
  tasksPending: number;
  tasksCompleted: number;
}

export interface AgentAvailability {
  total: number;
  available: string[];
  categories: {
    core: number;
    specialized: number;
  };
}

export interface ForgeStatus {
  project: {
    name: string;
    path: string;
    forgeVersion: string;
  };
  git: GitStatus;
  tests: TestCoverage;
  build: BuildStatus;
  governance: GovernanceHealth;
  agents: AgentAvailability;
  /**
   * Canonical project health. Sourced from the orchestrator's
   * `forge_get_health`; falls back to a local estimate that is explicitly
   * tagged via `source` so the UI can label it. Consumers MUST read this
   * rather than deriving their own number (contracts/dx-journeys.md).
   */
  health: ProjectHealth;
  timestamp: string;
}

export interface ProjectHealth {
  /** Null when nothing could be measured. */
  score: number | null;
  factors: { label: string; value: number; max: number }[];
  source: HealthSource;
  summary?: string;
}

export interface LastCommit {
  hash: string;
  message: string;
  date: string;
  author: string;
}

export interface LiveTestResults {
  passing: number;
  failing: number;
  skipped: number;
  lastRun: string | null;
}

const NO_RESULTS: LiveTestResults = { passing: 0, failing: 0, skipped: 0, lastRun: null };

export interface LiveContext {
  git: {
    branch: string;
    lastCommit: LastCommit | null;
    uncommittedCount: number;
    ahead: number;
    behind: number;
    /** Whether git was read here at all, and whether the branch follows one of a remote. */
    measured?: boolean;
    followsRemote?: boolean;
    /** Set when git was not run in this project, and why. The counts are 0 then. */
    notMeasured?: string;
  };
  tests: LiveTestResults;
  health: {
    score: number | null;
    factors: { label: string; value: number; max: number }[];
    /**
     * Where the score came from. "orchestrator" is the canonical source
     * (forge_get_health via MCP); "estimate" means the orchestrator was
     * unreachable and this is a locally-derived approximation that MUST be
     * labeled as such in the UI. See contracts/dx-journeys.md.
     */
    source: HealthSource;
    /** Orchestrator one-line summary, when canonical. */
    summary?: string;
  };
  timestamp: string;
}

/**
 * Where a displayed health score came from.
 *
 * "orchestrator" and "governance" are both CANONICAL MCP surfaces (L2/L3 and
 * L1-plugin-only respectively). "estimate" is locally derived and MUST be
 * labeled as non-canonical in the UI — see contracts/dx-journeys.md.
 */
export type HealthSource = "orchestrator" | "governance" | "estimate";

/** The canonical (non-estimate) sources, for consumers that must distinguish. */
export const CANONICAL_HEALTH_SOURCES: readonly HealthSource[] = [
  "orchestrator",
  "governance",
];

export class StatusService {
  private resolveRoot: () => string;

  /**
   * Accepts a fixed root or a resolver.
   *
   * The resolver form exists because the API server's project root is dynamic
   * — it follows the active runspace. This service was constructed once with
   * the startup cwd and `setProjectRoot` was never called, so after a runspace
   * switch the dashboard reported health and identity for the ORIGINAL project
   * while every other route had moved. Passing a resolver keeps the two in step
   * by construction. NEXUS: DIRECTIVE-NXTG-20260718-14.
   */
  constructor(projectRoot: string | (() => string)) {
    this.resolveRoot =
      typeof projectRoot === "function" ? projectRoot : () => projectRoot;
  }

  /**
   * The root as of RIGHT NOW.
   *
   * Deliberately NOT read by the probe helpers. Each read can return a
   * different value (the resolver follows the active runspace), so concurrent
   * probes within a single request could each describe a DIFFERENT project —
   * a response identifying project B while reporting project A's build status.
   * Public entry points snapshot this once and thread the snapshot down.
   * NEXUS: Codex re-gate 13 [P1].
   */
  private get currentRoot(): string {
    return this.resolveRoot();
  }

  /** Switch to a different project root (for multi-project support) */
  setProjectRoot(newRoot: string): void {
    this.resolveRoot = () => newRoot;
  }

  /**
   * Gather complete project status
   */
  async getStatus(): Promise<Result<ForgeStatus, Error>> {
    try {
      // Snapshot ONCE. Every probe and every output field below describes this
      // exact root, so a runspace switch mid-request yields the pre-switch
      // project in full rather than a blend of two.
      const root = this.currentRoot;

      const [git, coverage, results, build, governance, agents] = await Promise.all([
        this.getGitStatus(root),
        this.getTestCoverage(root),
        this.getCachedTestResults(root),
        this.getBuildStatus(root),
        this.getGovernanceHealth(root),
        this.getAgentAvailability(root),
      ]);

      const tests: TestCoverage = {
        ...coverage,
        passing: results.passing,
        total: results.passing + results.failing + results.skipped,
      };
      const health = await this.resolveHealth(
        root,
        {
          branch: git.branch,
          lastCommit: null,
          uncommittedCount: git.staged + git.modified + git.untracked,
          ahead: git.ahead,
          behind: git.behind,
          measured: git.measured,
          followsRemote: git.followsRemote,
        },
        results,
        governance,
      );

      const projectName = await this.getProjectName(root);
      const forgeVersion = await this.getForgeVersion(root);

      const status: ForgeStatus = {
        project: {
          name: projectName,
          path: root,
          forgeVersion,
        },
        git,
        tests,
        build,
        governance,
        agents,
        health,
        timestamp: new Date().toISOString(),
      };

      return Result.ok(status);
    } catch (error) {
      return Result.err(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  /**
   * Get git repository status
   */
  private async getGitStatus(root: string): Promise<GitStatus> {
    try {
      const status = await projectGitStatus(root);

      return {
        ...status,
        measured: true,
        hasUncommitted: status.modified + status.staged + status.untracked > 0,
      };
    } catch (error) {
      // Not a git repository or git not available
      return {
        branch: "unknown",
        ahead: 0,
        behind: 0,
        staged: 0,
        modified: 0,
        untracked: 0,
        hasUncommitted: false,
        measured: false,
        followsRemote: false,
        ...(error instanceof GitNotMeasuredError ? { notMeasured: error.message } : {}),
      };
    }
  }

  /**
   * Get test coverage from vitest
   */
  private async getTestCoverage(root: string): Promise<TestCoverage> {
    try {
      // Try to read coverage from coverage-final.json
      const coveragePath = path.join(
        root,
        "coverage",
        "coverage-summary.json",
      );

      try {
        const coverageData = await readCapped(coveragePath);
        const coverage = JSON.parse(coverageData);
        const total = coverage.total;

        return {
          lines: Math.round(total.lines.pct || 0),
          statements: Math.round(total.statements.pct || 0),
          functions: Math.round(total.functions.pct || 0),
          branches: Math.round(total.branches.pct || 0),
          passing: 0,
          total: 0,
        };
      } catch {
        // Coverage file doesn't exist, return defaults
        return {
          lines: 0,
          statements: 0,
          functions: 0,
          branches: 0,
          passing: 0,
          total: 0,
        };
      }
    } catch (error) {
      return {
        lines: 0,
        statements: 0,
        functions: 0,
        branches: 0,
        passing: 0,
        total: 0,
      };
    }
  }

  /**
   * Get build status
   */
  private async getBuildStatus(root: string): Promise<BuildStatus> {
    try {
      // Check if dist directory exists
      const distPath = path.join(root, "dist");
      try {
        await fs.access(distPath);
        return {
          status: "ok",
          lastBuild: new Date().toISOString(),
        };
      } catch {
        return {
          status: "unknown",
        };
      }
    } catch (error) {
      return {
        status: "error",
        errors: [error instanceof Error ? error.message : String(error)],
      };
    }
  }

  /**
   * Get governance health from governance.json
   */
  private async getGovernanceHealth(root: string): Promise<GovernanceHealth> {
    try {
      const governancePath = path.join(
        root,
        ".claude",
        "governance.json",
      );
      const data = await readCapped(governancePath);
      const governance: GovernanceState = JSON.parse(data);

      // The numbers in our old sample text were never measured.
      const constitution = isSampleConstitution(governance.constitution) ? undefined : governance.constitution;

      const workstreams = objectsIn(governance.workstreams);
      const activeWorkstreams = workstreams.filter(
        (ws) => ws.status === "active" || ws.status === "completed",
      );
      const blockedWorkstreams = workstreams.filter(
        (ws) => ws.status === "blocked",
      );

      // Count all tasks across workstreams
      let tasksPending = 0;
      let tasksCompleted = 0;

      for (const ws of workstreams) {
        for (const task of objectsIn(ws.tasks)) {
          if (task.status === "completed") {
            tasksCompleted++;
          } else {
            tasksPending++;
          }
        }
      }

      return {
        status: (constitution?.status?.toLowerCase() ?? "unknown") as
          | "active"
          | "blocked"
          | "pending"
          | "unknown",
        confidence: writtenConfidence(constitution),
        workstreamsActive: activeWorkstreams.length,
        workstreamsBlocked: blockedWorkstreams.length,
        tasksPending,
        tasksCompleted,
      };
    } catch (error) {
      return {
        status: "unknown",
        confidence: null,
        workstreamsActive: 0,
        workstreamsBlocked: 0,
        tasksPending: 0,
        tasksCompleted: 0,
      };
    }
  }

  /**
   * Get agent availability
   */
  private async getAgentAvailability(root: string): Promise<AgentAvailability> {
    try {
      const agentsPath = path.join(root, ".claude", "agents");
      const files = await fs.readdir(agentsPath);
      const agentFiles = files.filter((f) => f.endsWith(".md"));

      // Categorize agents
      const coreAgents = agentFiles.filter((f) =>
        f.includes("builder") || f.includes("planner") || f.includes("orchestrator") || f.includes("guardian"),
      );
      const specializedAgents = agentFiles.filter((f) => !coreAgents.includes(f));

      return {
        total: agentFiles.length,
        available: agentFiles.map((f) => f.replace(".md", "")),
        categories: {
          core: coreAgents.length,
          specialized: specializedAgents.length,
        },
      };
    } catch (error) {
      return {
        total: 0,
        available: [],
        categories: {
          core: 0,
          specialized: 0,
        },
      };
    }
  }

  /**
   * Get project name from package.json
   */
  private async getProjectName(root: string): Promise<string> {
    // Canonical first: `.forge/state.json:project_name` is what `forge init`
    // records and what the orchestrator reports as the project's identity.
    // package.json is a Node-only convention — a Rust/Python project, or any
    // bare `forge init` fixture, has no package.json at all and used to report
    // "unknown" here, which broke identity binding against the canonical
    // surface (contracts/dx-journeys.md — the same project must be identifiable
    // on both sides). NEXUS: DIRECTIVE-NXTG-20260718-14.
    try {
      const statePath = path.join(root, ".forge", "state.json");
      const state = JSON.parse(await readCapped(statePath));
      if (typeof state.project_name === "string" && state.project_name) {
        return state.project_name;
      }
    } catch {
      // No forge state — fall through to the Node convention.
    }

    try {
      const pkgPath = path.join(root, "package.json");
      const data = await readCapped(pkgPath);
      const pkg = JSON.parse(data);
      return pkg.name || "unknown";
    } catch {
      return "unknown";
    }
  }

  /**
   * Get forge version from package.json
   */
  private async getForgeVersion(root: string): Promise<string> {
    try {
      const pkgPath = path.join(root, "package.json");
      const data = await readCapped(pkgPath);
      const pkg = JSON.parse(data);
      return pkg.version || "0.0.0";
    } catch {
      return "0.0.0";
    }
  }

  /**
   * Gather live operational context (ephemeral, never written to governance.json)
   */
  async getLiveContext(): Promise<LiveContext> {
    // Same snapshot discipline as getStatus — one root per response.
    const root = this.currentRoot;

    // Git state
    let gitState: LiveContext["git"] = {
      branch: "unknown",
      lastCommit: null,
      uncommittedCount: 0,
      ahead: 0,
      behind: 0,
      measured: false,
      followsRemote: false,
    };
    try {
      const status = await projectGitStatus(root);
      const [hash, message, date, author] = (
        // Fails when there is no commit yet; the branch still counts then.
        await projectGit(root, "log", "-1", "--format=%H%x00%s%x00%aI%x00%an").catch(() => "")
      ).trimEnd().split("\0");

      gitState = {
        branch: status.branch,
        lastCommit: hash ? { hash: hash.slice(0, 7), message, date, author } : null,
        uncommittedCount: status.modified + status.staged + status.untracked,
        ahead: status.ahead,
        behind: status.behind,
        measured: true,
        followsRemote: status.followsRemote,
      };
    } catch (error) {
      // not a git repo - defaults are fine
      if (error instanceof GitNotMeasuredError) gitState.notMeasured = error.message;
    }

    // Test results
    const tests = await this.getCachedTestResults(root);

    // Health — canonical score comes from the orchestrator; the local
    // computation is a labeled last-resort estimate only.
    const governance = await this.getGovernanceHealth(root);
    const health = await this.resolveHealth(root, gitState, tests, governance);

    return {
      git: gitState,
      tests,
      health,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Read cached test results from .claude/state/test-results.json
   */
  private async getCachedTestResults(root: string): Promise<LiveTestResults> {
    try {
      const testPath = path.join(
        root,
        ".claude",
        "state",
        "test-results.json",
      );
      const data = await readCapped(testPath);
      const parsed = JSON.parse(data);
      const { passing = 0, failing = 0, skipped = 0 } = parsed;
      // One count that is none makes the others say nothing either.
      if (![passing, failing, skipped].every((count) => Number.isSafeInteger(count) && count >= 0)) return NO_RESULTS;
      const lastRun = parsed.lastRun ?? parsed.timestamp ?? null;
      return { passing, failing, skipped, lastRun: Number.isNaN(new Date(lastRun).getTime()) ? null : lastRun };
    } catch {
      return NO_RESULTS;
    }
  }

  /**
   * Resolve project health, preferring the canonical orchestrator score.
   *
   * Order: orchestrator `forge_get_health` (canonical) → local estimate.
   * The local path is retained ONLY as a labeled fallback so the dashboard
   * still renders when the orchestrator is unavailable.
   */
  private async resolveHealth(
    root: string,
    git: LiveContext["git"],
    tests: LiveTestResults,
    governance: GovernanceHealth,
  ): Promise<LiveContext["health"]> {
    // Tier 1 — the orchestrator, canonical whenever it is reachable.
    const canonical = await getOrchestratorHealth(root);

    if (canonical) {
      return {
        score: canonical.score,
        // Orchestrator findings grouped by category become the factor
        // breakdown, so the UI keeps a drill-down without inventing weights.
        factors: summarizeFindings(canonical.findings),
        source: "orchestrator",
        summary: canonical.summary,
      };
    }

    // Tier 2 — plugin-only (L1): no orchestrator binary, but the project
    // declares a governance MCP server. Still canonical, just a different
    // surface, so it must not be presented as a local estimate.
    const { getGovernanceHealth } = await import("./governance-health");
    const plugin = await getGovernanceHealth(root);

    if (plugin) {
      return {
        score: plugin.score,
        factors: [],
        source: "governance",
        summary: plugin.grade
          ? `Governance health: ${plugin.score}/100 (${plugin.grade})`
          : `Governance health: ${plugin.score}/100`,
      };
    }

    // Tier 3 — nothing canonical is reachable. Labeled, never presented as
    // canonical health (the DoD's hard FAIL condition).
    return {
      ...this.computeHealthScore(git, tests, governance),
      source: "estimate",
    };
  }

  /**
   * Derive a 0-100 health score from operational data.
   *
   * FALLBACK ONLY — this is not the canonical score. Anything surfacing it
   * must label it as an estimate (see resolveHealth). A part that nobody measured is left out: it gives
   * no points and takes none, and the screen says how many of the ESTIMATE_PARTS (types/health.ts) there are.
   */
  private computeHealthScore(
    git: LiveContext["git"],
    tests: LiveTestResults,
    governance: GovernanceHealth,
  ): Omit<LiveContext["health"], "source" | "summary"> {
    const factors: { label: string; value: number; max: number }[] = [];
    const add = (label: string, value: number, max: number) =>
      factors.push({ label, value: Math.round(Math.max(0, Math.min(max, value))), max });

    // Loses points for many uncommitted files
    if (git.measured) add("Git hygiene", 30 - git.uncommittedCount * 3, 30);
    // How many of the tests pass
    const totalTests = tests.passing + tests.failing + tests.skipped;
    if (totalTests > 0) add("Test health", (tests.passing / totalTests) * 30, 30);
    // The confidence (0 to 100) that a person wrote, less the blocked workstreams
    if (governance.confidence !== null) {
      add("Governance", (governance.confidence / 100) * 20 - governance.workstreamsBlocked * 5, 20);
    }
    // Loses points when the branch is behind its remote
    if (git.measured && git.followsRemote) add("Sync status", 20 - git.behind * 5, 20);

    if (factors.length === 0) return { score: null, factors };
    const possible = factors.reduce((sum, f) => sum + f.max, 0);
    return { score: Math.round((factors.reduce((sum, f) => sum + f.value, 0) / possible) * 100), factors };
  }

  /**
   * Format status for CLI output
   */
  static formatForCLI(status: ForgeStatus): string {
    const lines: string[] = [];

    lines.push("NXTG-Forge Status");
    lines.push("─────────────────");
    lines.push(`Project: ${status.project.name}`);
    lines.push(status.git.notMeasured ? `Git: ${status.git.notMeasured}` : `Branch: ${status.git.branch}`);

    // Test info
    if (status.tests.total > 0) {
      lines.push(`Tests: ${status.tests.passing} of ${status.tests.total} pass`);
    } else {
      lines.push("Tests: not measured");
    }
    if (status.tests.lines > 0) lines.push(`Coverage: ${status.tests.lines}% of the lines`);

    // Only looked for, never run
    lines.push(status.build.status === "ok" ? "Build: there is a dist folder, not checked" : "Build: not measured");

    // Governance
    lines.push(`Governance: ${status.governance.status.toUpperCase()}`);

    // Agents
    lines.push(`Agents: ${status.agents.total} available`);

    // Git changes
    if (status.git.hasUncommitted) {
      lines.push("");
      lines.push("Uncommitted changes:");
      if (status.git.staged > 0) {
        lines.push(`  Staged: ${status.git.staged}`);
      }
      if (status.git.modified > 0) {
        lines.push(`  Modified: ${status.git.modified}`);
      }
      if (status.git.untracked > 0) {
        lines.push(`  Untracked: ${status.git.untracked}`);
      }
    }

    return lines.join("\n");
  }
}
