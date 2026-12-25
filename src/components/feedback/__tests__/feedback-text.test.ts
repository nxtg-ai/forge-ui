// NEXUS: GoPMO 1.18.7.7.23. The feedback that a person takes to GitHub.
import { describe, expect, test } from "vitest";
import { discussionLink, feedbackText, LINK_LIMIT } from "../feedback-text";

describe("feedbackText", () => {
  test("takes the first line as the title and cuts a long one between two characters", () => {
    expect(feedbackText("Other", 3, "  First line \r\nSecond").title).toBe("First line");
    const { title } = feedbackText("Other", 3, "\u{1F600}".repeat(100));
    expect(title).toBe("\u{1F600}".repeat(79) + "\u2026");
  });
});

describe("discussionLink", () => {
  const link = (description: string) => discussionLink(feedbackText("Bug Report", 5, description));

  test.each([
    ["Latin letters", "a"],
    ["accents", "\u00e9"],
    ["Chinese", "\u4e2d"],
    ["emoji", "\u{1F600}"],
    ["line ends", "ab\n"],
  ])("never gives a link that GitHub refuses or loses at the sign-in: %s", (_name, piece) => {
    let whole = 0;
    for (let count = 50; count <= 7000; count += 350) {
      const { href, whole: fits } = link("x" + piece.repeat(count));
      expect(encodeURIComponent(href).length).toBeLessThanOrEqual(LINK_LIMIT);
      expect(new URL(href).searchParams.has("body")).toBe(fits);
      if (fits) whole += 1;
    }
    expect(whole).toBeGreaterThan(0);
  });

  test("does not break on half a character", () => {
    expect(new URL(link("cut \ud83d here").href).searchParams.get("title")).toBe("cut \ufffd here");
  });
});
