/**
 * Vision Parser
 * Extracts vision data from markdown format
 */

import * as crypto from "crypto";
import { CanonicalVision, StrategicGoal, Priority } from "../../types/vision";

// Vision file metadata
export interface VisionFileMetadata {
  version: string;
  created: string;
  updated: string;
  /** Goal descriptions and metric names carry backslash escapes (written since v3.5.15). */
  escaped?: boolean;
}

// Vision file content
export interface VisionFile {
  metadata: VisionFileMetadata;
  content: string;
}

/** VISION.md is there and cannot be read. The message is for the person: which line, and what to write. */
export class VisionFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VisionFileError";
  }
}

const isFence = (line: string) => line.trim() === "---";

/**
 * Where the front matter of a file is: the lines of its two fences. Null for a file that does not
 * start with one, which is all content.
 */
export function findFrontmatter(lines: readonly string[]): { open: number; close: number } | null {
  const open = lines.findIndex((line) => line.trim() !== "");
  if (open === -1 || !isFence(lines[open])) return null;
  const close = lines.findIndex((line, i) => i > open && isFence(line));
  return close === -1 ? null : { open, close };
}

/**
 * Parse vision file with YAML frontmatter
 */
export function parseVisionFile(content: string): VisionFile {
  const lines = content.split("\n");
  const front = findFrontmatter(lines);
  const frontmatterLines = front ? lines.slice(front.open + 1, front.close) : [];
  const contentLines = lines.slice(front ? front.close + 1 : 0).filter((line) => !isFence(line));

  // Parse YAML frontmatter manually (simplified)
  const metadata: VisionFileMetadata = {
    version: "1.0",
    created: new Date().toISOString(),
    updated: new Date().toISOString(),
  };

  for (const line of frontmatterLines) {
    const [key, ...valueParts] = line.split(":");
    if (key && valueParts.length > 0) {
      const value = valueParts.join(":").trim();
      // An indented key belongs to another one of the person's own.
      if (key.trimEnd() === "version") metadata.version = value;
      if (key.trimEnd() === "created") metadata.created = value;
      if (key.trimEnd() === "updated") metadata.updated = value;
      if (key.trimEnd() === "escaped") metadata.escaped = value === "true";
    }
  }

  return {
    metadata,
    content: contentLines.join("\n"),
  };
}

const GOAL_LINE = /^\d+\.\s+\[((?:\\.|[^\]\\])+)\](.*)$/;
const DEADLINE = /Deadline:\s*([^,]+)/i;
const isNoDate = (text: string) => Number.isNaN(new Date(text).getTime());

/**
 * The dates of a VISION.md that cannot be read, a sentence for each. It names the line and never quotes
 * it: the sentence also goes into the log, which lies outside the project.
 */
export function unreadableDates(content: string): string[] {
  const lines = content.split("\n");
  const front = findFrontmatter(lines);
  const found: string[] = [];
  let section = "";
  lines.forEach((line, i) => {
    if (front && i <= front.close) {
      const [key, ...value] = line.split(":");
      const name = key.trimEnd();
      if ((name === "created" || name === "updated") && value.length > 0 && isNoDate(value.join(":").trim())) {
        found.push(`Line ${i + 1} ("${name}") has no date that forge-ui can read. Write it like 2026-12-31.`);
      }
      return;
    }
    if (endsSection(line)) section = line.startsWith("## ") ? line.substring(3).trim().toLowerCase() : "";
    const deadline = section === "strategic goals" ? line.trim().match(GOAL_LINE)?.[2].match(DEADLINE) : null;
    if (deadline && isNoDate(deadline[1])) {
      found.push(`Line ${i + 1} has a deadline that is no date forge-ui can read. Write it like 2026-12-31, or take it out.`);
    }
  });
  return found;
}

/**
 * Extract vision data from markdown content
 */
export function extractVisionFromMarkdown(
  visionFile: VisionFile,
): CanonicalVision {
  const content = visionFile.content;
  const sections = parseMarkdownSections(content);
  // An older or handwritten file has no escapes, so its backslashes are text.
  const escaped = visionFile.metadata.escaped === true;

  const vision: CanonicalVision = {
    version: visionFile.metadata.version,
    created: new Date(visionFile.metadata.created),
    updated: new Date(visionFile.metadata.updated),
    mission: sections["mission"] || "",
    principles: parseList(sections["principles"] || ""),
    strategicGoals: parseStrategicGoals(sections["strategic goals"] || "", escaped),
    currentFocus: sections["current focus"] || "",
    successMetrics: parseMetrics(sections["success metrics"] || "", escaped),
    metadata: {},
  };

  return vision;
}

/** A section goes up to the next one, or to a heading above it: what is below that is not part of it. */
export const endsSection = (line: string) => line.startsWith("## ") || line.startsWith("# ");

/**
 * Parse markdown into sections
 */
export function parseMarkdownSections(
  content: string,
): Record<string, string> {
  const sections: Record<string, string> = {};
  const lines = content.split("\n");
  let currentSection = "";
  let sectionContent: string[] = [];

  for (const line of lines) {
    if (endsSection(line)) {
      // Save previous section
      if (currentSection) {
        sections[currentSection.toLowerCase()] = sectionContent.join("\n").trim();
      }
      // Start new section
      currentSection = line.startsWith("## ") ? line.substring(3).trim() : "";
      sectionContent = [];
    } else {
      sectionContent.push(line);
    }
  }

  // Save last section
  if (currentSection) {
    sections[currentSection.toLowerCase()] = sectionContent.join("\n").trim();
  }

  return sections;
}

/**
 * Parse a markdown list
 */
export function parseList(content: string): string[] {
  const lines = content.split("\n");
  const items: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith("- ") ||
      trimmed.startsWith("* ") ||
      /^\d+\. /.test(trimmed)
    ) {
      const item = trimmed.replace(/^(?:[-*]|\d+\.)\s+/, "");
      if (item) items.push(item);
    }
  }

  return items;
}

/**
 * Parse strategic goals from markdown
 */
export function parseStrategicGoals(content: string, escaped = false): StrategicGoal[] {
  const lines = content.split("\n");
  const goals: StrategicGoal[] = [];
  let currentGoal: Partial<StrategicGoal> | null = null;

  for (const line of lines) {
    const trimmed = line.trim();

    // Parse goal line (e.g., "1. [Goal Title] - Priority: High, Deadline: Q1 2026")
    // The title may carry "\\]" and "\\\\" (escapeGoalTitle in serializer.ts).
    const goalMatch = trimmed.match(GOAL_LINE);
    if (goalMatch) {
      if (currentGoal && isCompleteGoal(currentGoal)) {
        goals.push(currentGoal as StrategicGoal);
      }

      currentGoal = {
        id: crypto.randomBytes(8).toString("hex"),
        title: goalMatch[1].replace(/\\([\\\]])/g, "$1"),
        description: "",
        priority: Priority.MEDIUM,
        status: "not-started",
        progress: 0,
        metrics: [],
      };

      // Parse metadata from the rest of the line
      const metadata = goalMatch[2];
      const priorityMatch = metadata.match(/Priority:\s*(\w+)/i);
      const deadlineMatch = metadata.match(DEADLINE);

      if (priorityMatch) {
        const priority = Object.values(Priority).find((p) => p === priorityMatch[1].toLowerCase());
        if (priority) currentGoal.priority = priority;
      }
      if (deadlineMatch) {
        currentGoal.deadline = new Date(deadlineMatch[1]);
      }
    } else if (currentGoal && trimmed) {
      // Add to description; in an escaped file, without the backslash escapeGoalDescription put there
      currentGoal.description =
        (currentGoal.description || "") +
        (currentGoal.description ? " " : "") +
        (escaped ? trimmed.replace(/^\\(?=\\*(?:\d+\.\s+\[|---$))/, "") : trimmed);
    }
  }

  if (currentGoal && isCompleteGoal(currentGoal)) {
    goals.push(currentGoal as StrategicGoal);
  }
  return goals;
}

/**
 * Check if parsed goal has all required fields
 */
function isCompleteGoal(goal: Partial<StrategicGoal>): goal is StrategicGoal {
  return !!(
    goal.id &&
    goal.title &&
    goal.description !== undefined &&
    goal.priority &&
    goal.status &&
    goal.progress !== undefined &&
    goal.metrics
  );
}

/**
 * Parse success metrics
 */
export function parseMetrics(content: string, escaped = false): Record<string, string | number> {
  const lines = content.split("\n");
  const metrics: Record<string, string | number> = {};

  for (const line of lines) {
    const trimmed = line.trim();
    // In an escaped file the key may carry "\\:" and "\\\\" (escapeMetricKey in serializer.ts).
    const match = trimmed.match(escaped ? /^[-*]\s+((?:\\.|[^:\\])+):\s*(.+)$/ : /^[-*]\s+([^:]+):\s*(.+)$/);
    if (match) {
      const key = (escaped ? match[1].replace(/\\([\\:])/g, "$1") : match[1]).trim();
      const value = match[2].trim();

      // Try to parse as number
      const numValue = parseFloat(value);
      metrics[key] = isNaN(numValue) ? value : numValue;
    }
  }

  return metrics;
}
