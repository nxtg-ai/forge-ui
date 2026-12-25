/**
 * What a person's feedback looks like on GitHub, the link that takes it there, and the texts that an
 * earlier version kept in the browser while it said that they were submitted.
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import { logger } from "../../utils/browser-logger";

export const FEEDBACK_KINDS = ["Bug Report", "Feature Request", "UX Feedback", "Performance Issue", "Other"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export interface FeedbackText {
  category: "ideas" | "general";
  title: string;
  body: string;
}

const NEW_DISCUSSION = "https://github.com/nxtg-ai/forge-ui/discussions/new";
export const SECURITY_POLICY = "https://github.com/nxtg-ai/forge-ui/security/policy";
const TITLE_LENGTH = 80;

/**
 * GitHub answers 500 to a longer link, and a visitor who has to sign in first loses the text, because
 * the link is encoded once more on the way to the sign-in page. Measured on 2026-12-25: the first
 * limit is near 6500 characters, the second near 7680 of the twice encoded link.
 */
export const LINK_LIMIT = 6000;

/** The text as it will stand on GitHub: what the person wrote and chose, and nothing else. */
export function feedbackText(kind: FeedbackKind, rating: number, description: string): FeedbackText {
  const text = description.trim();
  const firstLine = [...text.split(/\r?\n/, 1)[0].trim()];
  return {
    category: kind === "Feature Request" ? "ideas" : "general",
    title: firstLine.length > TITLE_LENGTH ? `${firstLine.slice(0, TITLE_LENGTH - 1).join("")}…` : firstLine.join(""),
    body: `${text}\n\nKind: ${kind}\nRating: ${rating} of 5`,
  };
}

/** Half of a two-part character, as a cut-off emoji leaves it, would make encodeURIComponent throw. */
const encoded = (value: string) => encodeURIComponent(value.replace(/[\uD800-\uDFFF]/gu, "\uFFFD"));

/** The link to GitHub's form. `whole` is false when the text does not fit and has to be pasted there. */
export function discussionLink({ category, title, body }: FeedbackText): { href: string; whole: boolean } {
  const link = (fields: Record<string, string>) =>
    `${NEW_DISCUSSION}?${Object.entries(fields).map(([key, value]) => `${key}=${encoded(value)}`).join("&")}`;
  const href = link({ category, title, body });
  if (encodeURIComponent(href).length <= LINK_LIMIT) return { href, whole: true };
  return { href: link({ category, title }), whole: false };
}

const KEPT_KEY = "nxtg-beta-feedback";

export interface KeptText {
  /** The entry as it is stored, which is how it is found again. */
  id: string;
  description: string;
  rating: number;
  kind: FeedbackKind;
  /** The day it was written, if the entry says so. */
  day: string | null;
}

function keptEntries(): unknown[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEPT_KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch (error) {
    logger.warn("The feedback kept in this browser cannot be read; it is left as it is:", error);
    return [];
  }
}

/** The texts that never left this browser. An entry without a text is not shown and not touched. */
export function keptTexts(): KeptText[] {
  return keptEntries().flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { description, rating, category, timestamp } = entry as Record<string, unknown>;
    if (typeof description !== "string" || description.trim() === "") return [];
    const written = typeof timestamp === "string" ? new Date(timestamp) : null;
    return [
      {
        id: JSON.stringify(entry),
        description,
        rating: typeof rating === "number" && Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : 0,
        kind: FEEDBACK_KINDS.find((kind) => kind === category) ?? "Other",
        day: written && !Number.isNaN(written.getTime()) ? written.toLocaleDateString() : null,
      },
    ];
  });
}

/** Deletes one text, on the word of the person. Everything else in the list stays. */
export function deleteKeptText(id: string): void {
  const entries = keptEntries();
  const at = entries.findIndex((entry) => JSON.stringify(entry) === id);
  if (at < 0) return;
  entries.splice(at, 1);
  if (entries.length > 0) localStorage.setItem(KEPT_KEY, JSON.stringify(entries));
  else localStorage.removeItem(KEPT_KEY);
}
