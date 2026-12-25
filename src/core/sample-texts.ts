/**
 * The texts that forge-ui up to v3.5.19 wrote into projects that had none of their own. They describe
 * forge-ui, not the project. They are kept only to tell such a text from one that a person wrote: it is
 * a sample only while every word is still the same. Nothing writes them any more.
 *
 * No Node import: the dashboard uses this file too. NEXUS: GoPMO 1.18.7.7.22.
 */

/** .claude/VISION.md below its front matter, which holds the dates. The wording never changed since v3.0. */
export const SAMPLE_VISIONS = [
  `# Canonical Vision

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
- Code Coverage: > 80%`,
  `## Mission
Build exceptional software with AI-powered orchestration

## Goals
- Maximize development velocity
- Ensure code quality and maintainability
- Automate repetitive tasks
- Enable seamless team collaboration

## Constraints
- Maintain backward compatibility
- Ensure security best practices
- Follow SOLID principles
- Write comprehensive tests

## Success Metrics
- Code coverage > 80%
- Build time < 5 minutes
- Zero critical security issues
- Developer satisfaction > 90%

## Timeframe
6 months`,
];

/** The constitution of .claude/governance.json. */
const SAMPLE_CONSTITUTION: Record<string, unknown> = {
  directive: "Build and ship NXTG-Forge — AI-powered development governance",
  vision: ["Multi-agent orchestration via MCP", "Real-time governance dashboard", "Quality gates that guide, not block"],
  status: "EXECUTION",
  confidence: 75,
};

/** The lines that forge-ui wrote into the front matter. Any other line there is a person's. */
const SAMPLE_FRONT_LINE = /^(?:(?:version|created|updated|escaped): .*|title: Canonical Vision|engagementMode: builder|tags:| *- (?:vision|canonical|forge))$/;

/** Whether a vision file is still our sample text. Its dates and version do not count. */
export function isSampleVision(file: string): boolean {
  const [, front = "", body] = /^\s*(?:---\n([\s\S]*?)\n---\n)?([\s\S]*)$/.exec(file.replaceAll("\r\n", "\n"))!;
  return SAMPLE_VISIONS.includes(body.trim()) && front.split("\n").every((line) => line === "" || SAMPLE_FRONT_LINE.test(line));
}

/**
 * The confidence that a person wrote into the constitution, or null. Up to v3.5.23 our own setup wrote
 * 100 into every new project, which nobody had measured; neither that one nor the sample's counts. The
 * sample's 75 is still ours when only the directive beside it was changed. Outside of 0 to 100 it is none.
 */
export function writtenConfidence(constitution: { confidence?: unknown; updatedBy?: unknown; vision?: unknown } | null | undefined): number | null {
  const { confidence, updatedBy, vision } = constitution ?? {};
  if (typeof confidence !== "number" || !(confidence >= 0 && confidence <= 100)) return null;
  if (confidence === 100 && updatedBy === "/frg-init wizard") return null;
  if (confidence === SAMPLE_CONSTITUTION.confidence && JSON.stringify(vision) === JSON.stringify(SAMPLE_CONSTITUTION.vision)) return null;
  return confidence;
}

/** Whether a constitution is still our sample: the same four values and nothing else. */
export function isSampleConstitution(constitution: object | null | undefined): boolean {
  const entries = Object.entries(constitution ?? {});
  return (
    entries.length === Object.keys(SAMPLE_CONSTITUTION).length &&
    entries.every(([key, value]) => JSON.stringify(value) === JSON.stringify(SAMPLE_CONSTITUTION[key]))
  );
}
