// NEXUS: GoPMO 1.18.7.7.23. Random numbers stood on the screen as tokens and as the impact of a decision.
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { glob } from "glob";

vi.unmock("fs");
vi.unmock("node:fs");

/** Where chance is no value that a person reads: names of messages, and the shape of the grey boxes while a page loads. */
const ALLOWED = ["src/components/feedback/ToastSystem.tsx", "src/components/ui/LoadingStates.tsx", "src/components/ui/Skeleton.tsx"];

it("no screen shows a random number", async () => {
  const files = (await glob("src/{components,pages,hooks}/**/*.{ts,tsx}", { ignore: ["**/__tests__/**"] })).map((file) => file.replaceAll("\\", "/"));
  expect(files.length).toBeGreaterThan(100);
  // A name made of chance ends in toString(36); a pause is a setTimeout.
  const found = files.filter((file) =>
    readFileSync(file, "utf-8").split("\n").some((line) => line.includes("Math.random()") && !/toString\(36\)|setTimeout/.test(line)),
  );
  expect(found.sort()).toEqual(ALLOWED);
});
