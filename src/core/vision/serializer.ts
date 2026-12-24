/**
 * Vision Serializer
 * Converts vision data to markdown format
 */

import * as crypto from "crypto";
import { CanonicalVision, Priority } from "../../types/vision";
import { VisionEvent } from "../../types/vision";
import { endsSection, findFrontmatter, parseVisionFile } from "./parser";

/** The parts of a vision that can be saved. */
export const VISION_FIELDS = ["mission", "principles", "strategicGoals", "currentFocus", "successMetrics"] as const;
export type VisionField = (typeof VISION_FIELDS)[number];

/** The heading of each in the file. */
const SECTIONS: Record<VisionField, string> = {
  mission: "Mission",
  principles: "Principles",
  strategicGoals: "Strategic Goals",
  currentFocus: "Current Focus",
  successMetrics: "Success Metrics",
};

/** The lines below the heading of one section. */
function sectionLines(vision: CanonicalVision, field: VisionField): string[] {
  switch (field) {
    case "mission":
    case "currentFocus":
      return vision[field].split("\n");
    case "principles":
      return vision.principles.map((principle) => `- ${principle}`);
    case "strategicGoals":
      return vision.strategicGoals.flatMap((goal, i) => {
        const deadline = goal.deadline ? `, Deadline: ${goal.deadline.toISOString().split("T")[0]}` : "";
        const line = `${i + 1}. [${escapeGoalTitle(goal.title)}] - Priority: ${goal.priority}${deadline}`;
        return goal.description ? [line, `   ${escapeGoalDescription(goal.description)}`] : [line];
      });
    case "successMetrics":
      return Object.entries(vision.successMetrics).map(([key, value]) => `- ${escapeMetricKey(key)}: ${value}`);
  }
}

/**
 * The person's own file with only the given fields changed. Everything else stays the way it was:
 * other sections, words between them, other lines of the front matter, the line endings.
 */
export function updateVisionMarkdown(file: string, vision: CanonicalVision, fields: readonly VisionField[]): string {
  const cr = file.includes("\r\n") ? "\r" : "";
  const lines = file.split("\n");
  const front = findFrontmatter(lines);
  const head = front ? lines.slice(0, front.close) : ["---", `created: ${vision.created.toISOString()}`].map((line) => line + cr);
  const body = lines.slice(front ? front.close + 1 : 0);

  const setKey = (key: string, value: string) => {
    const at = head.map((line) => line.split(":")[0].trimEnd()).lastIndexOf(key);
    head.splice(at === -1 ? head.length : at, at === -1 ? 0 : 1, `${key}: ${value}${cr}`);
  };
  // The parser takes the last section of a name.
  const find = (field: VisionField) => {
    const at = body.map((line) => (line.startsWith("## ") ? line.substring(3).trim().toLowerCase() : "")).lastIndexOf(SECTIONS[field].toLowerCase());
    if (at === -1) return null;
    const next = body.findIndex((line, i) => i > at && endsSection(line));
    return { at, end: next === -1 ? body.length : next };
  };

  const toWrite = new Set(fields);
  const escapes = (["strategicGoals", "successMetrics"] as const).filter((field) => toWrite.has(field));
  if (escapes.length > 0 && !parseVisionFile(file).metadata.escaped) {
    setKey("escaped", "true");
    // From here on a backslash in the other of the two means something else, so it is written anew.
    for (const field of ["strategicGoals", "successMetrics"] as const) {
      const found = find(field);
      if (found && body.slice(found.at, found.end).some((line) => line.includes("\\"))) toWrite.add(field);
    }
  }
  setKey("version", vision.version);
  setKey("updated", vision.updated.toISOString());

  for (const field of toWrite) {
    const text = [...sectionLines(vision, field), ""].map((line) => line + cr);
    const found = find(field);
    if (found) {
      // Without a line break at the end of the file, the last line has none to split at.
      const last = found.end === body.length;
      body.splice(found.at + 1, found.end - found.at - 1, ...text.slice(0, last ? -1 : undefined), ...(last ? [""] : []));
    } else {
      while (body.length > 0 && body[body.length - 1].trim() === "") body.pop();
      body.push(...(body.length > 0 ? [cr] : []), `## ${SECTIONS[field]}${cr}`, ...text.slice(0, -1), "");
    }
  }
  return [...head, `---${cr}`, ...(front ? [] : [cr]), ...body].join("\n");
}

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

  for (const field of VISION_FIELDS) {
    lines.push(`## ${SECTIONS[field]}`, ...sectionLines(vision, field), "");
  }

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
