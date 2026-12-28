/**
 * The architecture decisions of a project: one JSON file for each in .claude/decisions. One file each,
 * so that two people who add decisions never have a merge conflict. The files belong to the project and
 * are not hidden from git. They can come from somebody else (a cloned repository), so every read and
 * write goes through contained-fs and a file is taken only as far as it fits.
 *
 * NEXUS: GoPMO 1.18.7.7.24.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { listInside, readInside, replaceInside, writeInside } from "./contained-fs";
import { getLogger } from "../utils/logger";

const logger = getLogger("DecisionStore");

export const DECISIONS_DIR = ".claude/decisions";
/** Above the largest proposal the server takes, each letter counted with 4 bytes. */
const MAX_DECISION_BYTES = 256 * 1024;
/** So many files are read. What forge-ui named itself comes first, the newest date before the others. */
export const MAX_DECISIONS = 500;
/** So many names are taken from the folder at all. */
const MAX_NAMES = 5000;
/** The names that saveProposal gives. */
const OWN_NAME = /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}\.json$/;
/** The id is the name of the file, so it is never more than a plain name. */
const ID = /^[a-z0-9][a-z0-9-]{0,99}$/i;

export const proposalSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).default(""),
  approach: z.string().max(10000).default(""),
  rationale: z.string().max(10000).default(""),
  tradeoffs: z.array(z.string().max(500)).max(50).default([]),
  impact: z.enum(["low", "medium", "high", "critical"]).default("medium"),
});
export type Proposal = z.infer<typeof proposalSchema>;

const savedSchema = proposalSchema.extend({
  status: z.enum(["proposed", "discussing", "approved", "rejected", "implemented"]),
  proposedAt: z.string().datetime({ offset: true }),
  decidedAt: z.string().datetime({ offset: true }).optional(),
  proposedBy: z.string().max(200).optional(),
  approvedBy: z.array(z.string().max(200)).max(50).optional(),
  relatedDecisions: z.array(z.string().max(200)).max(50).optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
});
export type SavedDecision = z.infer<typeof savedSchema> & { id: string };

export class DecisionError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409,
  ) {
    super(message);
    this.name = "DecisionError";
  }
}

const fileOf = (id: string): string => `${DECISIONS_DIR}/${id}.json`;

/** The file as it is, and what forge-ui understands of it. Null when there is no such file. */
async function read(root: string, id: string): Promise<{ raw: Record<string, unknown>; decision: SavedDecision } | null> {
  const text = await readInside(root, fileOf(id), { maxBytes: MAX_DECISION_BYTES });
  if (text === null) return null;
  const raw: unknown = JSON.parse(text);
  const decision = { ...savedSchema.parse(raw), id };
  return { raw: raw as Record<string, unknown>, decision };
}

export interface DecisionList {
  /** The newest first. */
  decisions: SavedDecision[];
  /** Files that are no decision, or that could not be read. */
  unreadable: string[];
  /** Files that were left out because there are so many. */
  notShown: number;
}

/** Writes nothing. */
export async function listDecisions(root: string): Promise<DecisionList> {
  const all = (await listInside(root, DECISIONS_DIR, { max: MAX_NAMES })) ?? [];
  const own = (name: string) => Number(OWN_NAME.test(name));
  const names = all.filter((name) => name.endsWith(".json")).sort((a, b) => own(b) - own(a) || (a < b ? 1 : -1));
  const decisions: SavedDecision[] = [];
  const unreadable: string[] = [];
  for (const name of names.slice(0, MAX_DECISIONS)) {
    const id = name.slice(0, -".json".length);
    try {
      const found = ID.test(id) ? await read(root, id) : undefined;
      if (found) decisions.push(found.decision);
      else if (found === undefined) unreadable.push(name);
    } catch (error) {
      // Only the kind of the error: its message can quote the file, and the log lies outside the project.
      logger.warn(`${DECISIONS_DIR}/${name} was not read`, { kind: error instanceof Error ? error.name : "unknown" });
      unreadable.push(name);
    }
  }
  decisions.sort((a, b) => Date.parse(b.proposedAt) - Date.parse(a.proposedAt));
  return { decisions, unreadable, notShown: Math.max(0, names.length - MAX_DECISIONS) };
}

export async function saveProposal(root: string, proposal: Proposal): Promise<SavedDecision> {
  const proposedAt = new Date().toISOString();
  const id = `${proposedAt.slice(0, 10)}-${randomBytes(4).toString("hex")}`;
  const saved = { ...proposal, status: "proposed" as const, proposedAt };
  await writeInside(root, fileOf(id), `${JSON.stringify(saved, null, 2)}\n`, { mode: "create", maxBytes: MAX_DECISION_BYTES });
  return { ...saved, id };
}

/** Approve or reject an open proposal. What else stands in its file stays there. */
export async function settleDecision(root: string, id: string, status: "approved" | "rejected"): Promise<SavedDecision> {
  const found = ID.test(id) ? await read(root, id) : null;
  if (!found) throw new DecisionError("This decision is not in the open project.", 404);
  if (found.decision.status !== "proposed" && found.decision.status !== "discussing") {
    throw new DecisionError(`This decision is ${found.decision.status} already, so nothing was changed.`, 409);
  }
  const decidedAt = new Date().toISOString();
  const settled = { ...found.raw, status, decidedAt };
  // A long file that was written without line breaks can only stay readable without them.
  const text = [`${JSON.stringify(settled, null, 2)}\n`, JSON.stringify(settled)].find((form) => Buffer.byteLength(form) <= MAX_DECISION_BYTES);
  if (text === undefined) throw new DecisionError("The file of this decision is too large, so nothing was changed.", 409);
  await replaceInside(root, fileOf(id), text, { maxBytes: MAX_DECISION_BYTES });
  return { ...found.decision, status, decidedAt };
}
