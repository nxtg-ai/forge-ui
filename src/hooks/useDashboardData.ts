/**
 * useDashboardData Hook
 * Fetches real data from API server with auto-refresh.
 * WebSocket updates come through the shared wsManager singleton.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { ProjectState, Agent, Blocker, Decision } from "../components/types";
import type { ForgeStatus, HealthSource } from "../services/status-service";
import { wsManager } from "../services/ws-manager";
import { logger } from "../utils/browser-logger";
import { apiFetch } from "../utils/api-fetch";
import { apiBase } from "../services/api-base";

// Endpoints are written "/api/..."; resolve them against the same-origin API base.
const apiUrl = (endpoint: string) => `${apiBase()}${endpoint.replace(/^\/api/, "")}`;

/**
 * Vision data structure from API
 */
export interface VisionData {
  mission: string;
  goals: string[];
  constraints: string[];
  successMetrics: string[];
  timeframe: string;
  /** The text that an older forge-ui wrote into projects without a vision, unchanged */
  isSample?: boolean;
  /** The server could not read it. That is not the same as having none. */
  notRead?: boolean;
  /** Not asked for yet: nothing is known about it. */
  pending?: boolean;
}

/** What the server sends: the goals as objects, the metrics by their names. */
type VisionAnswer = VisionData & { strategicGoals?: (string | { title?: string; description?: string })[] };

/**
 * Complete dashboard data structure
 */
export interface DashboardData {
  projectState: {
    /** Null when nobody has set one. */
    phase: string | null;
    /** The average of the workstreams' progress, or null when none has one. */
    progress: number | null;
    /** How many workstreams that average is from. */
    progressFrom: number;
    blockers: Blocker[];
    recentDecisions: Decision[];
    activeAgents: Agent[];
    /** null when no score has been measured — render unavailable, never 0. */
    healthScore: number | null;
    /** Provenance of healthScore — "estimate" must be labeled in the UI;
     *  null means no score was reported at all. */
    healthSource: HealthSource | null;
    /** How many parts of the estimate were measured. */
    healthParts: number;
  };
  visionData: {
    mission: string;
    goals: string[];
    constraints: string[];
    successMetrics: string[];
    timeframe: string;
    isSample?: boolean;
    notRead?: boolean;
    pending?: boolean;
  };
  forgeStatus: ForgeStatus | null;
  agents: Agent[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/**
 * What is shown while there is nothing to show: empty, never made up
 */
const DEFAULT_VISION: VisionData = {
  mission: "",
  goals: [],
  constraints: [],
  successMetrics: [],
  timeframe: "",
};

const DEFAULT_PROJECT_STATE: DashboardData["projectState"] = {
  phase: null,
  progress: null,
  progressFrom: 0,
  blockers: [],
  recentDecisions: [],
  activeAgents: [],
  healthScore: null,
  healthSource: null,
  healthParts: 0,
};

const PHASES = ["planning", "architecting", "building", "testing", "deploying"];
/** The phase that somebody set over the API, if it is one that the screen knows. */
const readPhase = (state: { phase?: unknown; metadata?: { currentPhase?: unknown } } | null) =>
  PHASES.find((phase) => phase === (state?.metadata?.currentPhase ?? state?.phase)) ?? null;

/** Project progress: the average of what governance.json says about the workstreams. */
function readProgress(governance: { workstreams?: { progress?: unknown }[] } | null) {
  const written = (governance?.workstreams ?? []).flatMap(({ progress }) =>
    typeof progress === "number" && Number.isFinite(progress) ? [Math.min(100, Math.max(0, progress))] : [],
  );
  const sum = written.reduce((total, progress) => total + progress, 0);
  return { progress: written.length === 0 ? null : Math.round(sum / written.length), progressFrom: written.length };
}

/**
 * Hook for fetching and managing live dashboard data
 */
export function useDashboardData(): DashboardData {
  const [projectState, setProjectState] =
    useState<DashboardData["projectState"]>(DEFAULT_PROJECT_STATE);
  const [visionData, setVisionData] = useState<VisionData>({ ...DEFAULT_VISION, pending: true });
  const [forgeStatus, setForgeStatus] = useState<ForgeStatus | null>(null);
  const [agents, setAgents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshIntervalRef = useRef<NodeJS.Timeout | null>(null);

  /**
   * Fetch data from a single endpoint with error handling
   */
  const fetchEndpoint = async <T,>(
    endpoint: string,
    fallback: T,
    none: T = fallback,
  ): Promise<T> => {
    try {
      const response = await apiFetch(apiUrl(endpoint));
      if (!response.ok) {
        logger.debug(`[Dashboard] ${endpoint} returned ${response.status}`);
        return fallback;
      }
      const json = await response.json();
      // null is an answer: there is none, for example no vision yet.
      if (json.data === null) return none;
      return json.data || json;
    } catch (err) {
      logger.debug(`[Dashboard] Failed to fetch ${endpoint}:`, err);
      return fallback;
    }
  };

  /**
   * Read the health score served by the API.
   *
   * The score is NOT computed here. The server sources it from the
   * orchestrator's `forge_get_health` (canonical) and falls back to a labeled
   * local estimate — see status-service.resolveHealth. Recomputing it in the
   * client is a contract violation (contracts/dx-journeys.md anti-patterns).
   */
  const readHealthScore = (status: ForgeStatus | null): number | null =>
    // null, NOT 0. Coercing an absent score to 0 rendered "0% — Attention
    // required" whenever the backend was down, which is a fabricated health
    // claim and made every downstream unavailable-state branch unreachable.
    status?.health?.score ?? null;

  /** Provenance of the served score, so the UI can flag non-canonical values. */
  const readHealthSource = (status: ForgeStatus | null): HealthSource | null =>
    status?.health?.source ?? null;

  /**
   * Fetch all dashboard data via HTTP
   */
  const fetchData = useCallback(async () => {
    try {
      setError(null);

      const [forgeStatusData, visionDataRaw, stateData, agentsData, governance] =
        await Promise.all([
          fetchEndpoint<ForgeStatus | null>("/api/forge/status", null),
          fetchEndpoint<VisionAnswer>("/api/vision", { ...DEFAULT_VISION, notRead: true }, DEFAULT_VISION),
          fetchEndpoint<Partial<ProjectState> | null>("/api/state", null),
          fetchEndpoint<Agent[]>("/api/agents/active", []),
          fetchEndpoint<{ workstreams?: { progress?: unknown }[] } | null>("/api/governance/state", null),
        ]);
      const measured = {
        ...readProgress(governance),
        healthScore: readHealthScore(forgeStatusData),
        healthSource: readHealthSource(forgeStatusData),
        healthParts: forgeStatusData?.health?.factors?.length ?? 0,
      };

      setForgeStatus(forgeStatusData);

      setVisionData({
        mission: visionDataRaw.mission || DEFAULT_VISION.mission,
        goals: Array.isArray(visionDataRaw.strategicGoals ?? visionDataRaw.goals)
          ? (visionDataRaw.strategicGoals ?? visionDataRaw.goals).map((g: string | { title?: string; description?: string }) =>
              typeof g === "string" ? g : g.title || g.description || "",
            )
          : [],
        constraints: Array.isArray(visionDataRaw.constraints)
          ? visionDataRaw.constraints
          : [],
        successMetrics: Array.isArray(visionDataRaw.successMetrics)
          ? visionDataRaw.successMetrics.map((m: string | { name?: string }) =>
              typeof m === "string" ? m : m.name || "",
            )
          : Object.keys(visionDataRaw.successMetrics ?? {}),
        timeframe: visionDataRaw.timeframe || DEFAULT_VISION.timeframe,
        isSample: visionDataRaw.isSample === true,
        notRead: visionDataRaw.notRead === true,
      });

      if (stateData) {
        setProjectState({
          phase: readPhase(stateData),
          blockers: stateData.blockers || [],
          recentDecisions: stateData.recentDecisions || [],
          activeAgents: agentsData || [],
          ...measured,
        });
      } else {
        setProjectState({
          ...DEFAULT_PROJECT_STATE,
          activeAgents: agentsData || [],
          ...measured,
        });
      }

      setAgents(agentsData || []);
      setLoading(false);
    } catch (err) {
      logger.error("[Dashboard] Error fetching data:", err);
      setError(
        err instanceof Error ? err.message : "Failed to fetch dashboard data",
      );
      setLoading(false);
    }
  }, []);

  /**
   * Manual refresh function
   */
  const refresh = useCallback(async () => {
    await fetchData();
  }, [fetchData]);

  /**
   * Initialize on mount: HTTP fetch + wsManager subscriptions
   */
  useEffect(() => {
    // Initial data fetch
    fetchData();

    // Subscribe to real-time updates via shared wsManager
    const unsubs = [
      wsManager.subscribe("state.update", (data: Partial<ProjectState> | null) => {
        if (data) {
          setProjectState((prev) => ({
            ...prev,
            phase: readPhase(data) ?? prev.phase,
            blockers: data.blockers || prev.blockers,
            recentDecisions: data.recentDecisions || prev.recentDecisions,
          }));
        }
      }),

      wsManager.subscribe("governance.update", (state: Parameters<typeof readProgress>[0]) => {
        if (state) setProjectState((prev) => ({ ...prev, ...readProgress(state) }));
      }),

      wsManager.subscribe("agent.activity", () => {
        // Refresh agents from API on activity events
        fetchEndpoint<Agent[]>("/api/agents/active", []).then((data) => {
          setAgents(data);
          setProjectState((prev) => ({ ...prev, activeAgents: data }));
        });
      }),

      // Asked again as a whole: a project without a vision must not keep the one shown before.
      wsManager.subscribe("vision.change", () => {
        fetchData();
      }),

      // Re-fetch all data when runspace changes
      wsManager.subscribe("runspace.activated", () => {
        fetchData();
      }),
    ];

    // Auto-refresh every 30 seconds as fallback
    refreshIntervalRef.current = setInterval(() => {
      fetchData();
    }, 30000);

    return () => {
      unsubs.forEach((unsub) => unsub());
      if (refreshIntervalRef.current) {
        clearInterval(refreshIntervalRef.current);
      }
    };
  }, [fetchData]);

  return {
    projectState,
    visionData,
    forgeStatus,
    agents,
    loading,
    error,
    refresh,
  };
}
