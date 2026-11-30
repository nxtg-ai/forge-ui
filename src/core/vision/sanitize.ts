/**
 * Clean every vision field before it is written to VISION.md (GHSA-c6cm-5wpm-gx44).
 *
 * The parser starts a section at any line beginning "## ", treats any line that trims to "---" as
 * a frontmatter fence, and reads "N. [title]" lines in the goals section to be goals. So:
 * - Control characters (C0 except tab and newline, DEL, C1) and bidi controls are removed.
 * - Mission and current focus may span lines. Their lines that would read like a heading get a
 *   backslash before the "#", and fence lines become "- - -".
 * - Every other field (principles, goal id, title, description and metrics, success-metric keys
 *   and values) is one line: line breaks become spaces.
 */

import type { CanonicalVision, StrategicGoal } from "../../types/vision";

// eslint-disable-next-line no-control-regex
const STRIP = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const LINE_BREAKS = /\r\n?|[\u2028\u2029\u0085]/g;

export const FIELD_LIMITS = {
  mission: 10_000,
  currentFocus: 5_000,
  principle: 1_000,
  goalId: 200,
  goalTitle: 500,
  goalDescription: 5_000,
  goalMetric: 500,
  metricKey: 200,
  metricValue: 500,
} as const;

function clean(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.slice(0, maxLength).replace(LINE_BREAKS, "\n").replace(STRIP, "");
}

/** One line: line breaks become spaces. */
export function cleanLine(value: unknown, maxLength: number): string {
  return clean(value, maxLength).replace(/\n+/g, " ");
}

/** Several lines, none of which can read like a heading or a frontmatter fence. */
export function cleanBlock(value: unknown, maxLength: number): string {
  return clean(value, maxLength)
    .split("\n")
    .map((line) => {
      if (line.trim() === "---") return line.replace("---", "- - -");
      return line.replace(/^(\s*)#/, "$1\\#");
    })
    .join("\n");
}

function cleanGoal(goal: StrategicGoal): StrategicGoal {
  return {
    ...goal,
    id: cleanLine(goal.id, FIELD_LIMITS.goalId),
    title: cleanLine(goal.title, FIELD_LIMITS.goalTitle),
    description: cleanLine(goal.description, FIELD_LIMITS.goalDescription),
    metrics: goal.metrics.map((m) => cleanLine(m, FIELD_LIMITS.goalMetric)),
  };
}

export function sanitizeVision(vision: CanonicalVision): CanonicalVision {
  // Collected in a Map and turned into own properties with Object.fromEntries, so no key (including
  // "__proto__" or "constructor") can reach an object's prototype.
  const metrics = new Map<string, string | number>();
  for (const [key, value] of Object.entries(vision.successMetrics)) {
    const safeKey = cleanLine(key, FIELD_LIMITS.metricKey);
    if (safeKey === "" || safeKey === "__proto__") continue;
    metrics.set(safeKey, typeof value === "number" ? value : cleanLine(value, FIELD_LIMITS.metricValue));
  }
  const successMetrics: Record<string, string | number> = Object.fromEntries(metrics);
  return {
    ...vision,
    mission: cleanBlock(vision.mission, FIELD_LIMITS.mission),
    currentFocus: cleanBlock(vision.currentFocus, FIELD_LIMITS.currentFocus),
    principles: vision.principles.map((p) => cleanLine(p, FIELD_LIMITS.principle)),
    strategicGoals: vision.strategicGoals.map(cleanGoal),
    successMetrics,
  };
}
