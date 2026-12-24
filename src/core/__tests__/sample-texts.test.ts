/**
 * Our old sample text is known while every word is the same, and is the person's from the first
 * changed word on. The files are what v3.0 to v3.5.19 wrote, taken from their packages and history.
 *
 * NEXUS: GoPMO 1.18.7.7.22.
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { isSampleConstitution, isSampleVision } from "../sample-texts";
import { VisionManager } from "../vision";
import { parseGovernanceJson } from "../../utils/intelligence-parser";

const FRONT = (extra = "") => `---\nversion: 1.0\ncreated: 2026-12-24T16:33:14.824Z\nupdated: 2026-12-24T16:33:14.824Z\n${extra}---\n\n`;
const BODY = `# Canonical Vision

## Mission
Build the Ultimate Chief of Staff for Developers - an AI-orchestrated system that amplifies developer productivity 10x

## Principles
- Developer Experience First - Every feature must delight developers
- Intelligence at Scale - Smart automation that learns and adapts
- Enterprise Grade - Production-ready, secure, and reliable
- Open and Extensible - Plugin architecture for infinite possibilities
- Speed is a Feature - Sub-second responses, instant feedback

## Strategic Goals
1. [Launch NXTG-Forge v3.0] - Priority: critical, Deadline: 2026-02-01
   Complete core infrastructure and orchestration engine
2. [Build AI Agent Ecosystem] - Priority: high, Deadline: 2026-03-01
   Create 20+ specialized agents for different development tasks

## Current Focus
Building core infrastructure and orchestration engine for v3.0 launch

## Success Metrics
- Bootstrap Time: < 30 seconds
- Parallel Agents: 10+
- State Recovery: < 2 seconds
- User Satisfaction: > 90%
- Code Coverage: > 80%
`;
const CONSTITUTION = {
  directive: "Build and ship NXTG-Forge — AI-powered development governance",
  vision: ["Multi-agent orchestration via MCP", "Real-time governance dashboard", "Quality gates that guide, not block"],
  status: "EXECUTION",
  confidence: 75,
};

describe("telling our sample from a person's text", () => {
  it.each([
    ["v3.5.19", FRONT("escaped: true\n") + BODY],
    ["up to v3.5.14", FRONT() + BODY],
    ["Windows line endings", (FRONT() + BODY).replaceAll("\n", "\r\n")],
    ["other dates and version", FRONT().replace("1.0", "1.7").replaceAll("2026-12", "2025-01") + BODY],
  ])("knows the vision: %s", (_name, file) => expect(isSampleVision(file)).toBe(true));

  it.each([
    ["one word changed", FRONT() + BODY.replace("Developers", "Bakers")],
    ["a line added", FRONT() + BODY + "- Bread: fresh\n"],
    ["a goal ticked off", FRONT() + BODY.replace("Priority: high", "Priority: low")],
    ["the sample quoted in a longer text", FRONT() + "# Notes\n\n" + BODY],
    ["empty", ""],
  ])("does not claim it: %s", (_name, file) => expect(isSampleVision(file)).toBe(false));

  it("knows the constitution, in any key order, and only as a whole", () => {
    expect(isSampleConstitution(CONSTITUTION)).toBe(true);
    expect(isSampleConstitution(Object.fromEntries(Object.entries(CONSTITUTION).reverse()))).toBe(true);
    for (const other of [{ ...CONSTITUTION, confidence: 76 }, { ...CONSTITUTION, updatedBy: "me" }, { directive: CONSTITUTION.directive }, {}, null, undefined]) {
      expect(isSampleConstitution(other)).toBe(false);
    }
  });
});

describe("a project that has our old sample text", () => {
  let dir: string;
  const p = (file: string) => path.join(dir, file);
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-sample-"));
    fs.mkdirSync(p(".claude"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("is told so, keeps the file untouched, and replaces it as a whole", async () => {
    const file = FRONT("escaped: true\n") + BODY;
    fs.writeFileSync(p(".claude/VISION.md"), file);
    const manager = new VisionManager(dir);
    await manager.initialize();
    expect(manager.getVisionForClient()).toMatchObject({ isSample: true });
    await manager.getVision();
    expect(fs.readFileSync(p(".claude/VISION.md"), "utf-8")).toBe(file);

    await manager.updateVision({ mission: "Sell shoes" });
    expect(manager.getVisionForClient()).toMatchObject({ isSample: false, mission: "Sell shoes", strategicGoals: [], principles: [], successMetrics: {} });
    const saved = fs.readFileSync(p(".claude/VISION.md"), "utf-8");
    expect(saved).toContain("Sell shoes");
    expect(saved).not.toMatch(/NXTG|Chief of Staff|Developer Experience|Bootstrap/);
  });

  it("keeps the rest once a word was changed", async () => {
    fs.writeFileSync(p(".claude/VISION.md"), FRONT("escaped: true\n") + BODY.replace("Developers", "Bakers"));
    const manager = new VisionManager(dir);
    await manager.initialize();
    expect(manager.getVisionForClient()).toMatchObject({ isSample: false });
    expect((await manager.updateVision({ mission: "Sell shoes" })).strategicGoals).toHaveLength(2);
  });

  it("does not get the sample directive as advice for an agent", async () => {
    const cards = async (constitution: object) => {
      fs.writeFileSync(p(".claude/governance.json"), JSON.stringify({ constitution }));
      return (await parseGovernanceJson(p(".claude/governance.json"))).map((card) => card.content);
    };
    expect(await cards(CONSTITUTION)).toEqual([]);
    expect(await cards({ ...CONSTITUTION, directive: "Sell shoes" })).toContain("Sell shoes");
  });
});
