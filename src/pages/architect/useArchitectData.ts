/**
 * Custom hook for Architect View data management
 * Handles decision fetching, WebSocket updates, and state management
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { apiClient } from "../../services/api-client";
import { logger } from "../../utils/browser-logger";
import type { ArchitectDecision, NewProposal } from "./types";

interface UseArchitectDataProps {
  isConnected: boolean;
  messages: unknown[];
  clearMessages: () => void;
  toast: {
    success: (title: string, options?: { message: string }) => void;
    error: (title: string, options?: { message: string }) => void;
    info: (title: string, options?: { message: string }) => void;
  };
}

interface UseArchitectDataReturn {
  decisions: ArchitectDecision[];
  /** Files of the project that could not be read as a decision. */
  unreadable: string[];
  /** Decisions that are left out of the list, because there are so many. */
  notShown: number;
  /** The project of the list. What is written or decided here is for it; undefined while there is no list. */
  folder: string | undefined;
  /** Why there is no list, when there is none. */
  loadError: string | null;
  loading: boolean;
  selectedDecision: ArchitectDecision | null;
  fetchDecisions: () => Promise<void>;
  handleSelectDecision: (decision: ArchitectDecision) => void;
  handleApprove: () => Promise<void>;
  handleReject: () => Promise<void>;
  /** Save a proposal. The answer is null when it is saved, else why it is not. */
  handlePropose: (proposal: NewProposal, forFolder: string) => Promise<string | null>;
  setSelectedDecision: (decision: ArchitectDecision | null) => void;
  isApproving: boolean;
}

export function useArchitectData({
  isConnected,
  messages,
  clearMessages,
  toast,
}: UseArchitectDataProps): UseArchitectDataReturn {
  const [decisions, setDecisions] = useState<ArchitectDecision[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedDecision, setSelectedDecision] = useState<ArchitectDecision | null>(null);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [notShown, setNotShown] = useState(0);
  const [folder, setFolder] = useState<string | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isApproving, setIsApproving] = useState(false);
  /** While this window saves, a message about a change is most likely about its own, so it shows no notice. */
  const saving = useRef(false);
  /** Only the answer to the newest question counts: an older one can be about another project. */
  const newest = useRef(0);
  /** The project of the last list. */
  const listOf = useRef<string | undefined>(undefined);

  // Fetch decisions
  const fetchDecisions = useCallback(async () => {
    const mine = ++newest.current;
    setLoading(true);
    try {
      interface BackendDecision {
        id?: string;
        title?: string;
        description?: string;
        approach?: string;
        rationale?: string;
        tradeoffs?: string[];
        impact?: string;
        status?: string;
        proposedBy?: string;
        proposedAt?: string;
        decidedAt?: string;
        approvedBy?: string[];
        consensus?: number;
        votes?: unknown;
        relatedDecisions?: string[];
        tags?: string[];
      }

      const response = await apiClient.getArchitectureDecisions();
      if (mine !== newest.current) return;
      if (!response.success || !response.data) throw new Error(response.error || "The server gave no list");
      const mappedDecisions: ArchitectDecision[] = (response.data as BackendDecision[]).map((d) => ({
        id: d.id || `decision-${Date.now()}`,
        title: d.title || d.approach || "Untitled Decision",
        description: d.description || "",
        approach: d.approach || "",
        rationale: d.rationale || "",
        tradeoffs: d.tradeoffs || [],
        impact: (d.impact as "low" | "medium" | "high" | "critical") || "medium",
        status: (d.status as "proposed" | "discussing" | "approved" | "rejected" | "implemented") || "proposed",
        proposedBy: d.proposedBy,
        proposedAt: d.proposedAt ? new Date(d.proposedAt) : new Date(),
        decidedAt: d.decidedAt ? new Date(d.decidedAt) : undefined,
        approvedBy: d.approvedBy,
        consensus: d.consensus,
        votes: d.votes as { approve: number; reject: number; abstain: number } | undefined,
        relatedDecisions: d.relatedDecisions,
        tags: d.tags,
      }));
      setDecisions(mappedDecisions);
      setUnreadable(response.unreadable ?? []);
      setNotShown(response.notShown ?? 0);
      setFolder(response.folder);
      setLoadError(null);
      // What is open on the page follows its file. It closes when it is gone, and when another project is
      // open now, which can have a decision with the same id.
      const sameProject = listOf.current === response.folder;
      listOf.current = response.folder;
      setSelectedDecision((open) => (open && sameProject ? mappedDecisions.find((d) => d.id === open.id) ?? null : null));
    } catch (error) {
      logger.error("Failed to fetch decisions:", error);
      if (mine !== newest.current) return;
      const message = error instanceof Error ? error.message : "Unknown error";
      setDecisions([]);
      setUnreadable([]);
      setNotShown(0);
      setFolder(undefined);
      setSelectedDecision(null);
      setLoadError(message);
      toast.error("Failed to load decisions", { message });
    } finally {
      if (mine === newest.current) setLoading(false);
    }
  }, [toast]);

  // Handle decision selection
  const handleSelectDecision = useCallback((decision: ArchitectDecision) => {
    setSelectedDecision(decision);
  }, []);

  /** Approve or reject what is open. It is said only after the server has saved it. */
  const settle = useCallback(
    async (to: "approved" | "rejected") => {
      if (!selectedDecision || folder === undefined || saving.current) return;
      if (selectedDecision.status !== "proposed" && selectedDecision.status !== "discussing") return;

      saving.current = true;
      setIsApproving(true);
      try {
        const response = await (to === "approved"
          ? apiClient.approveArchitectureDecision(selectedDecision.id, folder)
          : apiClient.rejectArchitectureDecision(selectedDecision.id, folder));
        if (!response.success) throw new Error(response.error);
        toast.success(`Decision ${to}`, { message: `"${selectedDecision.title}" is saved as ${to}` });
      } catch (error: unknown) {
        toast.error(`Not ${to}`, { message: error instanceof Error ? error.message : "Unknown error" });
      } finally {
        saving.current = false;
        setIsApproving(false);
      }
      // Also after a refusal: another window can have decided it.
      await fetchDecisions();
    },
    [selectedDecision, folder, fetchDecisions, toast],
  );

  const handleApprove = useCallback(() => settle("approved"), [settle]);
  const handleReject = useCallback(() => settle("rejected"), [settle]);

  const handlePropose = useCallback(
    async (proposal: NewProposal, forFolder: string): Promise<string | null> => {
      saving.current = true;
      try {
        const response = await apiClient.proposeArchitecture({ ...proposal, forFolder });
        if (!response.success || !response.data) return response.error || "The server did not say why";
        toast.success("Proposal saved", { message: `"${proposal.title.trim()}" is in .claude/decisions` });
      } catch (error: unknown) {
        return error instanceof Error ? error.message : "Unknown error";
      } finally {
        saving.current = false;
      }
      await fetchDecisions();
      return null;
    },
    [fetchDecisions, toast],
  );

  // Process WebSocket messages
  useEffect(() => {
    if (messages.length > 0) {
      messages.forEach((message: unknown) => {
        const typedMessage = message as { type?: string };
        if (typedMessage.type === "decision.made") {
          fetchDecisions();
          if (!saving.current) toast.info("Decision updated", { message: "Architecture decisions have been updated" });
        }
        // Another project is open now, and it has its own decisions.
        if (typedMessage.type === "runspace.activated") fetchDecisions();
      });
      clearMessages();
    }
  }, [messages, clearMessages, fetchDecisions, toast]);

  // While there was no connection, another window can have changed something or opened another project
  const wasLost = useRef(false);
  useEffect(() => {
    if (!isConnected) wasLost.current = true;
    else if (wasLost.current) {
      wasLost.current = false;
      fetchDecisions();
    }
  }, [isConnected, fetchDecisions]);

  // Initial data load
  useEffect(() => {
    fetchDecisions();
  }, [fetchDecisions]);

  return {
    decisions,
    unreadable,
    notShown,
    folder,
    loadError,
    loading,
    selectedDecision,
    fetchDecisions,
    handleSelectDecision,
    handleApprove,
    handleReject,
    handlePropose,
    setSelectedDecision,
    isApproving,
  };
}
