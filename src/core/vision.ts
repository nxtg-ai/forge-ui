/**
 * Canonical Vision System
 * Manages the strategic vision and alignment checking
 */

import * as crypto from "crypto";
import { Logger } from "../utils/logger";
import { ContainedPathError, ensureDirInside, readInside, writeInside } from "../services/contained-fs";
import { isSampleVision } from "./sample-texts";
import { sanitizeVision } from "./vision/sanitize";

const MAX_VISION_FILE_BYTES = 128 * 1024;
// vision-events.json keeps the newest events that fit (GHSA-c6cm-5wpm-gx44).
const MAX_EVENTS_FILE_BYTES = 1024 * 1024;
const MAX_EVENTS = 1000;
// When the history does not fit, events over this size lose their data, the largest first, before
// any event is dropped: one oversized update must not push the rest of the history out.
const MAX_EVENT_BYTES = 64 * 1024;
// An older file may be larger; up to this size it loads and keeps its newest events.
const MAX_EVENTS_READ_BYTES = 16 * 1024 * 1024;
const VISION_FILE = ".claude/VISION.md";
const EVENTS_FILE = ".claude/vision-events.json";
import {
  CanonicalVision,
  VisionEvent,
  AlignmentResult,
  Decision,
  VisionUpdate,
  PropagationResult,
  CanonicalVisionSchema,
  VisionEventSchema,
  AlignmentResultSchema,
  StrategicGoal,
  Priority,
} from "../types/vision";
import {
  parseVisionFile,
  extractVisionFromMarkdown,
  VisionFile,
  VisionFileMetadata,
  VisionFileError,
  unreadableDates,
} from "./vision/parser";
import {
  visionToMarkdown,
  updateVisionMarkdown,
  emptyVision,
  VISION_FIELDS,
} from "./vision/serializer";

const logger = new Logger("VisionManager");

type ClientVision = Omit<CanonicalVision, "version" | "updated"> & {
  version?: string;
  updated?: Date;
  /** A line of the current focus, where the five steps put it. */
  timeframe?: string;
  /** Every metric that the file names, one line of text each */
  statedMetrics: string[];
  isSample: boolean;
};

/** What VISION.md holds, or an error that says in plain words what is wrong in it. */
function readVision(content: string): CanonicalVision {
  const read = CanonicalVisionSchema.safeParse(extractVisionFromMarkdown(parseVisionFile(content)));
  if (read.success) return read.data;
  const wrong = unreadableDates(content);
  const where = wrong.length > 0 ? wrong.slice(0, 5).join(" ") : `Look at: ${read.error.issues.map((issue) => issue.path.join(".")).join(", ")}.`;
  throw new VisionFileError(`forge-ui cannot read ${VISION_FILE}. ${where} Nothing in the file was changed.`);
}

/** There is a vision that this save must not write over. */
export class VisionExistsError extends Error {}

export class VisionManager {
  private projectRoot: string;
  /** Null while the project has no vision, or none was loaded yet (see `loaded`). */
  private currentVision: CanonicalVision | null = null;
  /** Whether the vision file was read, also when there is none. False after a file that could not be read. */
  private loaded = false;
  /** The vision is the text that older versions of forge-ui put there, unchanged. */
  private sample = false;
  /** The text of VISION.md when it was last read or written here, so that a change by somebody else is seen. */
  private fileText: string | null = null;
  /** Saves run one after the other: each starts from what the one before it wrote. */
  private saving: Promise<unknown> = Promise.resolve();
  private events: VisionEvent[] = [];
  /** Events that vision-events.json does not have yet, because it could not be read. */
  private unsaved: VisionEvent[] = [];
  private subscribers: Set<(vision: CanonicalVision) => void> = new Set();

  constructor(projectPath: string) {
    this.projectRoot = projectPath;
  }

  /** Switch to a different project root (for multi-project support) */
  setProjectRoot(newRoot: string): void {
    this.projectRoot = newRoot;
    this.currentVision = null;
    this.loaded = false;
    this.sample = false;
    this.fileText = null;
    this.events = [];
    this.unsaved = [];
  }

  /**
   * Initialize the vision system
   */
  async initialize(): Promise<void> {
    // Ensure .claude is a real folder inside the project
    await ensureDirInside(this.projectRoot, ".claude");

    // Load event history first: the first save of a vision records an event,
    // and that must add to the history on disk, not replace it.
    let eventsError: unknown;
    try {
      await this.loadEvents();
    } catch (error) {
      eventsError = error;
    }

    // A project without a vision stays without one: nothing is written for looking at it.
    await this.loadVision();

    if (eventsError !== undefined) {
      throw eventsError;
    }

    logger.info("Vision system initialized");
  }

  /**
   * Load vision from file. Null when the project has none.
   */
  async loadVision(): Promise<CanonicalVision | null> {
    const root = this.projectRoot;
    try {
      const content = await readInside(root, VISION_FILE, { maxBytes: MAX_VISION_FILE_BYTES });
      this.checkRoot(root);
      return this.take(content);
    } catch (error) {
      if (this.projectRoot === root) this.forget();
      throw error;
    }
  }

  /** What was read before is not what the project has now. */
  private forget(): void {
    this.loaded = false;
    this.currentVision = null;
    this.sample = false;
  }

  /** The dashboard can open another project while a file is read. What was read is not that project's. */
  private checkRoot(root: string): void {
    if (this.projectRoot !== root) throw new Error("Another project was opened meanwhile");
  }

  /** Make the content of VISION.md the current vision. Throws when it does not hold one. */
  private take(content: string | null): CanonicalVision | null {
    const vision = content === null ? null : readVision(content);
    this.currentVision = vision;
    this.sample = content !== null && isSampleVision(content);
    this.fileText = content;
    this.loaded = true;
    if (vision) logger.info("Vision loaded successfully", { version: vision.version });
    else logger.info("The project has no vision yet");
    return vision;
  }

  /**
   * Update vision with changes, or write the first one. Only the parts that are set change in the
   * file. Our old sample text is replaced as a whole: its goals must not stay behind a mission that
   * the person wrote.
   */
  updateVision(updates: VisionUpdate, { onlyIfNone = false } = {}): Promise<CanonicalVision> {
    const root = this.projectRoot;
    const save = this.saving.then(() => this.applyUpdate(root, updates, onlyIfNone));
    this.saving = save.catch(() => undefined);
    return save;
  }

  private async applyUpdate(root: string, updates: VisionUpdate, onlyIfNone: boolean): Promise<CanonicalVision> {
    this.checkRoot(root);
    // The file may have come or changed since it was read, for example with a git pull. One that
    // cannot be read throws here, so it is never written over.
    const content = await readInside(root, VISION_FILE, { maxBytes: MAX_VISION_FILE_BYTES });
    this.checkRoot(root);
    if (!this.loaded || content !== this.fileText) this.take(content);

    const previous = this.currentVision;
    const own = previous && !this.sample ? previous : null;
    // Asked of the file that is there now, not of what a window saw before.
    if (own && onlyIfNone) throw new VisionExistsError("This project has a vision by now, so nothing was saved. You find it in the Vision view.");
    const base = own ?? emptyVision();
    const fields = VISION_FIELDS.filter((field) => updates[field] !== undefined);
    if (own && fields.length === 0) return own;

    // Create a candidate vision with updates applied
    const candidateVision: CanonicalVision = {
      ...base,
      updated: new Date(),
      version: previous ? this.incrementVersion(previous.version) : "1.0",
    };

    // Apply updates to candidate
    if (updates.mission !== undefined) {
      candidateVision.mission = updates.mission;
    }
    if (updates.principles !== undefined) {
      candidateVision.principles = updates.principles;
    }
    if (updates.strategicGoals !== undefined) {
      candidateVision.strategicGoals = updates.strategicGoals;
    }
    if (updates.currentFocus !== undefined) {
      candidateVision.currentFocus = updates.currentFocus;
    }
    if (updates.successMetrics !== undefined) {
      candidateVision.successMetrics = updates.successMetrics;
    }

    // Validate the updated vision before applying
    const validationResult = CanonicalVisionSchema.safeParse(candidateVision);
    if (!validationResult.success) {
      const errors = validationResult.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ");
      throw new Error(`Invalid vision data: ${errors}`);
    }

    // The cleaned values of the fields this update set, never the request body (which can carry
    // unknown keys). The other fields stay the way the file has them.
    const cleaned = sanitizeVision(validationResult.data);
    const data: Partial<CanonicalVision> = Object.fromEntries(fields.map((field) => [field, cleaned[field]]));
    const saved: CanonicalVision = own ? { ...validationResult.data, ...data } : cleaned;
    if (!own && !VISION_FIELDS.some((field) => (typeof saved[field] === "string" ? saved[field].trim() : Object.keys(saved[field]).length > 0))) {
      throw new Error("Invalid vision data: there is nothing in it to save");
    }

    // Save first; the in-memory vision changes only once the file is written.
    const markdown = own ? updateVisionMarkdown(content!, saved, fields) : visionToMarkdown(saved);
    if (Buffer.byteLength(markdown, "utf-8") > MAX_VISION_FILE_BYTES) {
      throw new Error("Vision document exceeds maximum allowed size");
    }
    // Once more, right before the write: a git pull can have put another file there since the first look.
    if ((await readInside(root, VISION_FILE, { maxBytes: MAX_VISION_FILE_BYTES })) !== content) {
      throw new VisionExistsError("The vision was changed by somebody else at this moment, so nothing was saved. Look at it and save again.");
    }
    await writeInside(root, VISION_FILE, markdown, { mode: previous ? "replace" : "create", maxBytes: MAX_VISION_FILE_BYTES });
    logger.info("Vision saved to file");
    if (this.projectRoot === root) {
      this.currentVision = saved;
      this.sample = false;
      this.fileText = markdown;
    }

    await this.recordEvent(root, {
      id: crypto.randomBytes(8).toString("hex"),
      timestamp: new Date(),
      type: previous ? "updated" : "created",
      actor: "user",
      data,
      ...(previous ? { previousVersion: previous.version } : {}),
      newVersion: saved.version,
    });

    // Propagate to subscribers
    if (this.projectRoot === root) await this.propagateVisionUpdate(saved);

    logger.info("Vision updated", { version: saved.version });
    return saved;
  }

  /**
   * Increment version number
   */
  private incrementVersion(version: string): string {
    const parts = version.split(".");
    const patch = parseInt(parts[parts.length - 1]) || 0;
    parts[parts.length - 1] = String(patch + 1);
    return parts.join(".");
  }

  /**
   * Get vision history
   */
  async getVisionHistory(): Promise<VisionEvent[]> {
    return [...this.events];
  }

  /**
   * Check alignment of a decision with vision
   */
  async checkAlignment(decision: Decision): Promise<AlignmentResult> {
    if (!this.currentVision) {
      throw new Error("No vision loaded");
    }

    const violations: Array<{
      principle: string;
      reason: string;
      severity: "minor" | "major" | "critical";
    }> = [];

    const suggestions: string[] = [];
    let score = 1.0;

    // Check against principles
    for (const principle of this.currentVision.principles) {
      const alignment = this.checkPrincipleAlignment(decision, principle);
      if (!alignment.aligned) {
        violations.push({
          principle,
          reason: alignment.reason,
          severity: alignment.severity,
        });
        score -= alignment.penalty;
      }
    }

    // Check against strategic goals
    const goalAlignment = this.checkGoalAlignment(
      decision,
      this.currentVision.strategicGoals,
    );
    if (!goalAlignment.aligned) {
      score -= 0.2;
      suggestions.push(...goalAlignment.suggestions);
    }

    // Generate suggestions based on violations
    if (violations.length > 0) {
      suggestions.push(
        "Consider reviewing the decision against core principles",
      );
      suggestions.push("Ensure the decision supports strategic goals");
    }

    return {
      aligned: violations.length === 0,
      score: Math.max(0, Math.min(1, score)),
      violations,
      suggestions,
      // Only what a rule below looks at for this decision
      checked:
        this.currentVision.strategicGoals.some(({ status }) => status === "in-progress") ||
        this.currentVision.principles.some(
          (principle) => principle.includes("Enterprise Grade") || (principle.includes("Developer Experience") && decision.impact === "high"),
        ),
    };
  }

  /**
   * Check alignment with a specific principle
   */
  private checkPrincipleAlignment(
    decision: Decision,
    principle: string,
  ): {
    aligned: boolean;
    reason: string;
    severity: "minor" | "major" | "critical";
    penalty: number;
  } {
    // Simplified alignment check - in production, use NLP/AI
    const principleKeywords = principle.toLowerCase().split(/\s+/);
    const decisionText =
      `${decision.description} ${decision.rationale}`.toLowerCase();

    // Check for conflicting patterns
    if (
      principle.includes("Developer Experience") &&
      decision.impact === "high"
    ) {
      if (!decisionText.includes("developer") && !decisionText.includes("dx")) {
        return {
          aligned: false,
          reason: "High impact decision does not consider developer experience",
          severity: "major",
          penalty: 0.3,
        };
      }
    }

    if (
      principle.includes("Enterprise Grade") &&
      decisionText.includes("prototype")
    ) {
      return {
        aligned: false,
        reason: "Prototype approach conflicts with enterprise-grade principle",
        severity: "minor",
        penalty: 0.1,
      };
    }

    return {
      aligned: true,
      reason: "",
      severity: "minor",
      penalty: 0,
    };
  }

  /**
   * Check alignment with strategic goals
   */
  private checkGoalAlignment(
    decision: Decision,
    goals: StrategicGoal[],
  ): {
    aligned: boolean;
    suggestions: string[];
  } {
    const activeGoals = goals.filter((g) => g.status === "in-progress");
    const decisionText =
      `${decision.description} ${decision.rationale}`.toLowerCase();

    const suggestions: string[] = [];
    let supportsGoal = false;

    for (const goal of activeGoals) {
      const goalText = `${goal.title} ${goal.description}`.toLowerCase();
      const goalKeywords = goalText.split(/\s+/).filter((w) => w.length > 3);

      // Check if decision supports any active goal
      const overlap = goalKeywords.filter((kw) =>
        decisionText.includes(kw),
      ).length;
      if (overlap > 2) {
        supportsGoal = true;
        break;
      }
    }

    if (!supportsGoal && activeGoals.length > 0) {
      suggestions.push(
        `Consider how this decision supports active goal: ${activeGoals[0].title}`,
      );
      suggestions.push("Align decision rationale with strategic priorities");
    }

    return {
      aligned: supportsGoal || activeGoals.length === 0,
      suggestions,
    };
  }

  /**
   * Propagate vision updates to agents
   */
  async propagateVisionUpdate(
    vision: CanonicalVision,
  ): Promise<PropagationResult> {
    const result: PropagationResult = {
      success: true,
      agentsNotified: [],
      failures: [],
    };

    // Notify all subscribers
    for (const subscriber of this.subscribers) {
      try {
        subscriber(vision);
        result.agentsNotified.push("subscriber");
      } catch (error) {
        result.success = false;
        result.failures.push({
          agentId: "subscriber",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // In production, would notify actual agents via message queue
    logger.info("Vision propagated", {
      notified: result.agentsNotified.length,
      failures: result.failures.length,
    });

    return result;
  }

  /**
   * Subscribe to vision updates
   */
  subscribe(callback: (vision: CanonicalVision) => void): () => void {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  }

  /**
   * Add an event to the history that is on disk now. A history that cannot be read is not written
   * over; the event waits in memory for the next save that can read it.
   */
  private async recordEvent(root: string, event: VisionEvent): Promise<void> {
    const here = () => this.projectRoot === root;
    if (here()) this.unsaved.push(event);
    const waiting = here() ? [...this.unsaved] : [event];
    let onDisk: VisionEvent[];
    try {
      onDisk = await this.readEvents(root);
    } catch (error) {
      if (here()) this.events.push(event);
      // A link or a device in its place is refused aloud, like on every other write.
      if (error instanceof ContainedPathError && error.reason !== "too-large") throw error;
      logger.warn("vision-events.json could not be loaded, so it is not overwritten; this event is kept in memory only", {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const { events, json } = this.fitEvents([...onDisk, ...waiting]);
    if (here()) this.events = events;
    await writeInside(root, EVENTS_FILE, json, { maxBytes: MAX_EVENTS_FILE_BYTES });
    if (here()) this.unsaved = [];
  }

  /** The event with only the names of the fields it set. */
  private withoutData(event: VisionEvent): VisionEvent {
    const fields = VISION_FIELDS.filter((field) => (event.data as Record<string, unknown> | undefined)?.[field] !== undefined);
    const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 200) : "");
    return {
      id: text(event.id),
      timestamp: event.timestamp,
      type: text(event.type) as VisionEvent["type"],
      actor: text(event.actor),
      data: { omitted: "too large", fields },
      ...(event.previousVersion === undefined ? {} : { previousVersion: text(event.previousVersion) }),
      newVersion: text(event.newVersion),
    };
  }

  /**
   * Load event history (inside the project, no symlinks, size-capped)
   */
  private async loadEvents(): Promise<void> {
    const root = this.projectRoot;
    this.events = [];
    const { events } = this.fitEvents(await this.readEvents(root));
    this.checkRoot(root);
    this.events = events;
    logger.info(`Loaded ${events.length} vision events`);
  }

  private async readEvents(root: string): Promise<VisionEvent[]> {
    const content = await readInside(root, EVENTS_FILE, { maxBytes: MAX_EVENTS_READ_BYTES });
    const parsed: unknown = content === null ? [] : JSON.parse(content);
    return (Array.isArray(parsed) ? parsed : []).map((e) => {
      const event = e as Record<string, unknown>;
      return {
        ...event,
        timestamp: new Date(event.timestamp as string),
      } as VisionEvent;
    });
  }

  /** The newest events that fit under MAX_EVENTS and MAX_EVENTS_FILE_BYTES, and their JSON. */
  private fitEvents(all: VisionEvent[]): { events: VisionEvent[]; json: string } {
    const events = all.slice(-MAX_EVENTS);
    // What each event takes in the file: its own JSON, indented by two, and the separator.
    const sizeOf = (event: VisionEvent) => {
      const json = JSON.stringify(event, null, 2);
      return Buffer.byteLength(json, "utf-8") + 2 * json.split("\n").length + 2;
    };
    const sizes = events.map(sizeOf);
    let total = sizes.reduce((sum, size) => sum + size, 2);
    const large = sizes.flatMap((size, i) => (size > MAX_EVENT_BYTES ? [i] : [])).sort((a, b) => sizes[b] - sizes[a]);
    for (const i of large) {
      if (total <= MAX_EVENTS_FILE_BYTES) break;
      events[i] = this.withoutData(events[i]);
      total -= sizes[i];
      sizes[i] = sizeOf(events[i]);
      total += sizes[i];
    }
    let drop = 0;
    while (total > MAX_EVENTS_FILE_BYTES && drop < events.length - 1) total -= sizes[drop++];
    const kept = events.slice(drop);
    return { events: kept, json: JSON.stringify(kept, null, 2) };
  }

  /**
   * Get current vision
   */
  getCurrentVision(): CanonicalVision | null {
    return this.currentVision;
  }

  /**
   * The vision as VISION.md has it now: a git pull or an editor may have changed the file. In one line
   * with the saves, so that a read which began before a save does not bring the old text back.
   */
  getVision(): Promise<CanonicalVision | null> {
    const read = this.saving.then(() => this.readAgain());
    this.saving = read.catch(() => undefined);
    return read;
  }

  private async readAgain(): Promise<CanonicalVision | null> {
    const root = this.projectRoot;
    try {
      const content = await readInside(root, VISION_FILE, { maxBytes: MAX_VISION_FILE_BYTES });
      if (this.projectRoot === root) return this.loaded && content === this.fileText ? this.currentVision : this.take(content);
    } catch (error) {
      if (this.projectRoot === root) {
        this.forget();
        throw error;
      }
    }
    // Another project was opened meanwhile: its vision is the one to show.
    return this.readAgain();
  }

  /**
   * What the dashboard gets: the vision, with a mark on our old sample text. Null when there is none.
   * What the file leaves out is undefined: no date and no version is made up for it.
   */
  getVisionForClient(): ClientVision | null {
    if (!this.currentVision) return null;
    const front = /^\s*---\r?\n([\s\S]*?)\n---/.exec(this.fileText ?? "")?.[1] ?? "";
    // The five steps put the metrics and the timeframe into the current focus (project-vision.ts).
    const { currentFocus, successMetrics } = this.currentVision;
    const timeframe = /^[ \t]*Timeframe:[ \t]*(\S.*)$/m.exec(currentFocus)?.[1].trim();
    const listed = /^[ \t]*Success looks like:[ \t]*\r?\n((?:[ \t]*- .*(?:\r?\n|$))+)/m.exec(currentFocus)?.[1] ?? "";
    return {
      ...this.currentVision,
      version: /^version[ \t]*:[ \t]*\S/m.test(front) ? this.currentVision.version : undefined,
      updated: /^updated[ \t]*:[ \t]*\S/m.test(front) ? this.currentVision.updated : undefined,
      timeframe,
      statedMetrics: [...Object.entries(successMetrics).map(([name, value]) => `${name}: ${value}`), ...listed.split("\n").flatMap((line) => line.trim().slice(2).trim() || [])],
      isSample: this.sample,
    };
  }

  async captureVision(text: string): Promise<CanonicalVision> {
    // Parse vision from text input
    const updates: VisionUpdate = {
      mission: text,
      currentFocus: text,
    };
    return this.updateVision(updates);
  }

  isHealthy(): boolean {
    return this.loaded;
  }
}

// Export alias for API compatibility
export const VisionSystem = VisionManager;
