// @vitest-environment node
/**
 * The pr-summary step in .github/workflows/pr-protection.yml must pass on a fork PR. A fork's
 * GITHUB_TOKEN is read-only, so posting a comment fails with "Resource not accessible by
 * integration" and turns the check red on every outside contribution. On a fork PR the step writes
 * the table to the run summary instead; on a same-repo PR it still comments.
 *
 * This runs the step's real script with a fake context, github and core.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-05 follow-up (forge-pm al:4225982be7862102; forge-plugin #158).
 */
import { describe, it, expect, vi } from "vitest";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

const WORKFLOW = path.resolve(__dirname, "../../../.github/workflows/pr-protection.yml");

function stepScript(): string {
  const yml = fs.readFileSync(WORKFLOW, "utf-8");
  const job = yml.slice(yml.indexOf("  pr-summary:"));
  const start = job.indexOf("script: |");
  expect(start).toBeGreaterThan(0);
  const lines = job.slice(start).split("\n").slice(1);
  const body: string[] = [];
  for (const line of lines) {
    if (line.trim() !== "" && !line.startsWith("            ")) break;
    body.push(line.slice(12));
  }
  // The workflow expressions are filled in by Actions before the script runs.
  return body.join("\n").replace(/\$\{\{\s*needs\.[\w-]+\.result\s*\}\}/g, "success");
}

async function run(headFullName: string) {
  const createComment = vi.fn().mockResolvedValue({});
  const summary = { addRaw: vi.fn(), write: vi.fn().mockResolvedValue(undefined) };
  summary.addRaw.mockReturnValue(summary);
  const core = { summary, info: vi.fn() };
  const context = {
    repo: { owner: "nxtg-ai", repo: "forge-ui" },
    issue: { number: 7 },
    payload: { pull_request: { head: { repo: { full_name: headFullName } } } },
  };
  const github = { rest: { issues: { createComment } } };
  const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor;
  await new AsyncFunction("github", "context", "core", stepScript())(github, context, core);
  return { createComment, summary };
}

describe("pr-summary on fork PRs", () => {
  it("writes the table to the run summary and posts no comment for a fork", async () => {
    const r = await run("contributor/forge-ui");
    expect(r.createComment).not.toHaveBeenCalled();
    expect(r.summary.addRaw).toHaveBeenCalledWith(expect.stringContaining("## PR Protection Summary"));
    expect(r.summary.write).toHaveBeenCalledTimes(1);
  });

  it("still comments on a PR from a branch in this repository", async () => {
    const r = await run("nxtg-ai/forge-ui");
    expect(r.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ owner: "nxtg-ai", repo: "forge-ui", issue_number: 7 }),
    );
    expect(r.summary.write).not.toHaveBeenCalled();
  });
});
