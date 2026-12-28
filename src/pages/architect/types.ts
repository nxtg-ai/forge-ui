/**
 * Type definitions for Architect View components
 */

import type { ArchitectureDecision } from "../../components/types";

export interface ArchitectDecision extends Omit<ArchitectureDecision, "consensus" | "signedOffBy"> {
  id: string;
  title: string;
  description: string;
  approach: string;
  rationale: string;
  tradeoffs: string[];
  impact: "low" | "medium" | "high" | "critical";
  status: "proposed" | "discussing" | "approved" | "rejected" | "implemented";
  /** Only when its file names somebody: forge-ui does not know who you are. */
  proposedBy?: string;
  proposedAt: Date;
  /** When it was approved or rejected. */
  decidedAt?: Date;
  approvedBy?: string[];
  /** Only when something counted votes; forge-ui does not. */
  consensus?: number;
  votes?: { approve: number; reject: number; abstain: number };
  relatedDecisions?: string[];
  tags?: string[];
}

/** What the form asks for. */
export type NewProposal = Pick<ArchitectDecision, "title" | "description" | "approach" | "rationale" | "tradeoffs" | "impact">;

export interface ImpactAnalysis {
  performance: number;
  scalability: number;
  maintainability: number;
  security: number;
  cost: number;
  timeline: number;
  risks: string[];
  opportunities: string[];
}
