// @vitest-environment node
/**
 * Numbers about forge-ui come from the release's counts.json, not from typing.
 *
 * NEXUS: DIRECTIVE-NXTG-20261223-04 part C (wbs 1.18.7.6.2).
 */
import { describe, it, expect, vi } from "vitest";
import { spawnSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import yaml from "js-yaml";

const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, ".github/scripts/counts.mjs");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf-8");

function run(report: unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-counts-"));
  try {
    const file = path.join(dir, "report.json");
    fs.writeFileSync(file, JSON.stringify(report));
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, file], { encoding: "utf-8" });
    return { status, stdout, stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("counts.mjs", () => {
  it("prints the passed tests of a successful run, with the package version", () => {
    const { status, stdout } = run({ success: true, numTotalTests: 12, numPassedTests: 11, numPendingTests: 1 });
    expect(status).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      schema: "nxtg-forge-counts.v1",
      product: "forge-ui",
      version: JSON.parse(read("package.json")).version,
      counts: { tests: 11 },
    });
  });

  it.each([
    ["a failed run", { success: false, numPassedTests: 11 }, "did not succeed"],
    ["no tests", { success: true, numPassedTests: 0 }, "no count"],
    ["a report without the number", { success: true }, "no count"],
  ])("prints no number for %s", (_name, report, message) => {
    const { status, stdout, stderr } = run(report);
    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain(message);
  });
});

describe("where the numbers go", () => {
  it("the release attaches counts.json, made from its own full test run", () => {
    interface Step { name?: string; run?: string; with?: Record<string, unknown> }
    const { jobs } = yaml.load(read(".github/workflows/deploy.yml")) as { jobs: Record<string, { steps: Step[] }> };
    const gate = jobs["quality-gates"].steps;
    const tests = gate.findIndex((s) => s.run?.includes("--outputFile.json=test-results.json"));
    const write = gate.findIndex((s) => s.run?.includes("counts.mjs test-results.json > counts.json"));
    expect(tests).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(tests);
    const create = jobs.release.steps.find((s) => s.name === "Create GitHub Release");
    expect(String(create?.with?.files).split("\n")).toContain("counts.json");
  });

  it("the README types no count of tests, agents, commands, skills or hooks", () => {
    const typed = read("README.md")
      .split("\n")
      .flatMap((line, i) =>
        [...line.matchAll(/\b\d[\d,]*\+? (?:[a-z]+ )?(?:tests|agents|commands|skills|hooks)\b/gi)].map((m) => `README.md:${i + 1} says "${m[0]}"`),
      );
    expect(typed).toEqual([]);
  });
});
