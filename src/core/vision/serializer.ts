/**
 * Vision Serializer
 * Converts vision data to markdown format
 */

import * as crypto from "crypto";
import { CanonicalVision, Priority } from "../../types/vision";
import { VisionEvent } from "../../types/vision";

/**
 * Convert vision to markdown
 */
export function visionToMarkdown(vision: CanonicalVision): string {
  const lines: string[] = [];

  // YAML frontmatter
  lines.push("---");
  lines.push(`version: ${vision.version}`);
  lines.push(`created: ${vision.created.toISOString()}`);
  lines.push(`updated: ${vision.updated.toISOString()}`);
  // Tells the parser that descriptions and metric names below carry escapes.
  lines.push("escaped: true");
  lines.push("---");
  lines.push("");

  // Content
  lines.push("# Canonical Vision");
  lines.push("");

  lines.push("## Mission");
  lines.push(vision.mission);
  lines.push("");

  lines.push("## Principles");
  for (const principle of vision.principles) {
    lines.push(`- ${principle}`);
  }
  lines.push("");

  lines.push("## Strategic Goals");
  for (let i = 0; i < vision.strategicGoals.length; i++) {
    const goal = vision.strategicGoals[i];
    const deadline = goal.deadline
      ? `, Deadline: ${goal.deadline.toISOString().split("T")[0]}`
      : "";
    lines.push(
      `${i + 1}. [${escapeGoalTitle(goal.title)}] - Priority: ${goal.priority}${deadline}`,
    );
    if (goal.description) {
      lines.push(`   ${escapeGoalDescription(goal.description)}`);
    }
  }
  lines.push("");

  lines.push("## Current Focus");
  lines.push(vision.currentFocus);
  lines.push("");

  lines.push("## Success Metrics");
  for (const [key, value] of Object.entries(vision.successMetrics)) {
    lines.push(`- ${escapeMetricKey(key)}: ${value}`);
  }
  lines.push("");

  return lines.join("\n");
}

/** A vision with nothing in it yet. It is never written to a project as it is. */
export function emptyVision(): CanonicalVision {
  return {
    version: "1.0",
    created: new Date(),
    updated: new Date(),
    mission: "",
    principles: [],
    strategicGoals: [],
    currentFocus: "",
    successMetrics: {},
  };
}

/**
 * A goal title sits between "[" and "]" on its line, so a "]" in it would end
 * the title early (GHSA-c6cm-5wpm-gx44 R3). Backslash-escape "\\" and "]";
 * parseStrategicGoals undoes it.
 */
export function escapeGoalTitle(title: string): string {
  return title.replace(/\\/g, "\\\\").replace(/\]/g, "\\]");
}

/**
 * A description is on a line of its own, so one that starts like a goal ("2. [") or is a fence
 * ("---") would be read as one. It gets a backslash in front; parseStrategicGoals takes it off.
 */
export function escapeGoalDescription(description: string): string {
  return description.trim().replace(/^(?=\\*(?:\d+\.\s+\[|---$))/, "\\");
}

/** The first ":" on a metric's line ends its key. Backslash-escape "\\" and ":"; parseMetrics undoes it. */
export function escapeMetricKey(key: string): string {
  return key.replace(/[\\:]/g, "\\$&");
}
