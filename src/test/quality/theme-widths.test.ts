/**
 * Tailwind takes max-w-md from --spacing-md before its own scale. Our theme sets --spacing-md to 1rem,
 * so the sign-in form, the feedback form and the messages were 1 to 3rem wide (from v3.1.0 to v3.5.21).
 * Every spacing name that is also a width name needs a width of its own.
 * @vitest-environment node
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.unmock("fs");

const css = readFileSync("src/index.css", "utf-8");
const names = [...css.matchAll(/--spacing-([a-z][a-z0-9]*|\d[a-z]+):/g)].map((match) => match[1]);

describe("widths in the theme", () => {
  it("finds the names to check", () => expect(names).toEqual(expect.arrayContaining(["sm", "md", "lg", "xl", "2xl"])));

  it.each(names)("max-w-%s is a width to read in, not a spacing", (name) => {
    const width = new RegExp(`--max-width-${name}: (\\d+)rem;`).exec(css)?.[1];
    expect(Number(width)).toBeGreaterThanOrEqual(20);
  });
});
