/**
 * Canonical Vision System
 * Manages the strategic vision and alignment checking
 */

import * as crypto from "crypto";
import { Logger } from "../utils/logger";
import { ensureDirInside, readInside, writeInside } from "../services/contained-fs";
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
const UPDATE_FIELDS = ["mission", "principles", "strategicGoals", "currentFocus", "successMetrics"] as const;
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
} from "./vision/parser";
import {
  visionToMarkdown,
  emptyVision,
} from "./vision/serializer";

const logger = new Logger("VisionManager");

export class VisionManager {
  private projectRoot: string;
  /** Null while the project has no vision, or none was loaded yet (see `loaded`). */
  private currentVision: CanonicalVision | null = null;
  /** Whether the vision file was read, also when there is none. False after a file that could not be read. */
  private loaded = false;
  /** The vision is the text that older versions of forge-ui put there, unchanged. */
  private sample = false;
  private events: VisionEvent[] = [];
  private subscribers: Set<(vision: CanonicalVision) => void> = new Set();
  // True when vision-events.json exists but could not be loaded. Saving would
  // replace that history with what is in memory, so saves are skipped.
  private eventsLoadFailed = false;

  constructor(projectPath: string) {
    this.projectRoot = projectPath;
  }

  /** Switch to a different project root (for multi-project support) */
  setProjectRoot(newRoot: string): void {
    this.projectRoot = newRoot;
    this.currentVision = null;
    this.loaded = false;
    this.sample = false;
    this.events = [];
    this.eventsLoadFailed = false;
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
    this.loaded = false;
    this.currentVision = null;
    this.sample = false;
    const content = await readInside(this.projectRoot, VISION_FILE, { maxBytes: MAX_VISION_FILE_BYTES });
    if (content === null) {
      logger.info("The project has no vision yet");
      this.loaded = true;
      return null;
    }
    {
      const visionFile = parseVisionFile(content);

      // Extract vision from markdown
      const vision = extractVisionFromMarkdown(visionFile);

      // Validate with schema
      this.currentVision = CanonicalVisionSchema.parse(vision);
      this.sample = isSampleVision(content);
      this.loaded = true;

      logger.info("Vision loaded successfully", {
        version: this.currentVision.version,
      });

      return this.currentVision;
    }
  }


  /**
   * Clean every field, check the size cap, and write VISION.md inside the
   * project. Returns the cleaned vision; nothing in memory changes here, so a
   * refused save leaves the current vision unchanged.
   */
  private async saveVision(vision: CanonicalVision, mode: "create" | "replace"): Promise<CanonicalVision> {
    const sanitizedVision = sanitizeVision(vision);
    const markdown = visionToMarkdown(sanitizedVision);
    if (Buffer.byteLength(markdown, "utf-8") > MAX_VISION_FILE_BYTES) {
      throw new Error("Vision document exceeds maximum allowed size");
    }
    await writeInside(this.projectRoot, VISION_FILE, markdown, { mode, maxBytes: MAX_VISION_FILE_BYTES });
    logger.info("Vision saved to file");
    return sanitizedVision;
  }

  /**
   * Update vision with changes, or write the first one. Our old sample text is replaced as a whole:
   * its goals must not stay behind a mission that the person wrote.
   */
  async updateVision(updates: VisionUpdate): Promise<CanonicalVision> {
    // The file may have come or changed since it was read, for example with a git pull. One that
    // cannot be read throws here, so it is never written over.
    if (!this.currentVision || this.sample) await this.loadVision();
    const previous = this.currentVision;
    const base = previous && !this.sample ? previous : emptyVision();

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

    // Save first; the in-memory vision changes only once the file is written.
    const saved = await this.saveVision(validationResult.data, previous ? "replace" : "create");
    this.currentVision = saved;
    this.sample = false;

    // The event keeps the cleaned values of the fields this update set, never
    // the request body (which can carry unknown keys).
    const data: Partial<CanonicalVision> = {};
    for (const field of UPDATE_FIELDS) {
      if (updates[field] !== undefined) {
        Object.assign(data, { [field]: saved[field] });
      }
    }
    await this.recordEvent({
      id: crypto.randomBytes(8).toString("hex"),
      timestamp: new Date(),
      type: previous ? "updated" : "created",
      actor: "user",
      data,
      ...(previous ? { previousVersion: previous.version } : {}),
      newVersion: saved.version,
    });

    // Propagate to subscribers
    await this.propagateVisionUpdate(saved);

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
   * Record vision event
   */
  private async recordEvent(event: VisionEvent): Promise<void> {
    this.events.push(event);
    await this.saveEvents();
  }

  /** The event with only the names of the fields it set. */
  private withoutData(event: VisionEvent): VisionEvent {
    const fields = UPDATE_FIELDS.filter((field) => (event.data as Record<string, unknown> | undefined)?.[field] !== undefined);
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
    let parsed: unknown;
    try {
      const content = await readInside(this.projectRoot, EVENTS_FILE, { maxBytes: MAX_EVENTS_READ_BYTES });
      if (content === null) {
        this.events = [];
        this.eventsLoadFailed = false;
        return;
      }
      parsed = JSON.parse(content);
    } catch (error) {
      this.events = [];
      this.eventsLoadFailed = true;
      throw error;
    }
    this.eventsLoadFailed = false;
    const events = Array.isArray(parsed) ? parsed : [];
    this.events = events.map((e) => {
      const event = e as Record<string, unknown>;
      return {
        ...event,
        timestamp: new Date(event.timestamp as string),
      } as VisionEvent;
    });
    this.trimEvents();
    logger.info(`Loaded ${this.events.length} vision events`);
  }

  /** Keep the newest events that fit under MAX_EVENTS and MAX_EVENTS_FILE_BYTES. Returns the JSON. */
  private trimEvents(): string {
    if (this.events.length > MAX_EVENTS) {
      this.events = this.events.slice(-MAX_EVENTS);
    }
    // What each event takes in the file: its own JSON, indented by two, and the separator.
    const sizeOf = (event: VisionEvent) => {
      const json = JSON.stringify(event, null, 2);
      return Buffer.byteLength(json, "utf-8") + 2 * json.split("\n").length + 2;
    };
    const sizes = this.events.map(sizeOf);
    let total = sizes.reduce((sum, size) => sum + size, 2);
    const large = sizes.flatMap((size, i) => (size > MAX_EVENT_BYTES ? [i] : [])).sort((a, b) => sizes[b] - sizes[a]);
    for (const i of large) {
      if (total <= MAX_EVENTS_FILE_BYTES) break;
      this.events[i] = this.withoutData(this.events[i]);
      total -= sizes[i];
      sizes[i] = sizeOf(this.events[i]);
      total += sizes[i];
    }
    let drop = 0;
    while (total > MAX_EVENTS_FILE_BYTES && drop < this.events.length - 1) total -= sizes[drop++];
    if (drop > 0) this.events = this.events.slice(drop);
    return JSON.stringify(this.events, null, 2);
  }

  /**
   * Save event history inside the project, keeping the newest events that fit
   * under MAX_EVENTS and MAX_EVENTS_FILE_BYTES.
   */
  private async saveEvents(): Promise<void> {
    const serialized = this.trimEvents();
    if (this.eventsLoadFailed) {
      logger.warn("vision-events.json could not be loaded, so it is not overwritten; this event is kept in memory only");
      return;
    }
    await writeInside(this.projectRoot, EVENTS_FILE, serialized, { maxBytes: MAX_EVENTS_FILE_BYTES });
  }

  /**
   * Get current vision
   */
  getCurrentVision(): CanonicalVision | null {
    return this.currentVision;
  }

  // API compatibility methods
  async getVision(): Promise<CanonicalVision | null> {
    if (!this.loaded) {
      await this.loadVision();
    }
    return this.currentVision;
  }

  /** What the dashboard gets: the vision, with a mark on our old sample text. Null when there is none. */
  getVisionForClient(): (CanonicalVision & { isSample: boolean }) | null {
    return this.currentVision && { ...this.currentVision, isSample: this.sample };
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
