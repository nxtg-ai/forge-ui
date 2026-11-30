// @vitest-environment node
/**
 * .github/scripts/dco-check.sh, run by .github/workflows/dco.yml on every PR: each non-merge commit
 * needs a "Signed-off-by:" line with the author's email, bot authors excepted.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-04 (contributor readiness, emma-soul ruling Dx3 2753bfad).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

const SCRIPT = path.resolve(__dirname, "../../../.github/scripts/dco-check.sh");

let repo: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf-8" }).trim();

function commit(message: string, author = "Ada Dev <ada@example.com>"): string {
  fs.appendFileSync(path.join(repo, "f.txt"), `${message}\n`);
  git("add", "f.txt");
  git("-c", "user.name=Committer", "-c", "user.email=committer@example.com", "commit", "-q", "--author", author, "-m", message);
  return git("rev-parse", "HEAD");
}

function check(base: string, head: string) {
  const r = spawnSync("bash", [SCRIPT, base, head], { cwd: repo, encoding: "utf-8" });
  return { code: r.status, out: r.stdout + r.stderr };
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "dco-check-"));
  git("init", "-q", "-b", "main");
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe("DCO sign-off check", () => {
  it("passes when every commit is signed off by its author", () => {
    const base = commit("base");
    commit("feat: one\n\nSigned-off-by: Ada Dev <ada@example.com>");
    const head = commit("fix: two\n\nSigned-off-by: Ada Dev <ADA@example.com>");
    const r = check(base, head);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("DCO: 2 commit(s) signed off.");
  });

  it("fails when one commit has no sign-off, and names it", () => {
    const base = commit("base");
    commit("feat: signed\n\nSigned-off-by: Ada Dev <ada@example.com>");
    const head = commit("fix: unsigned");
    const r = check(base, head);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/MISSING sign-off for <ada@example.com> on [0-9a-f]{12} fix: unsigned/);
    expect(r.out).toContain("git commit -s");
  });

  it("fails when the sign-off names someone other than the author", () => {
    const base = commit("base");
    const head = commit("feat: x\n\nSigned-off-by: Someone Else <else@example.com>");
    expect(check(base, head).code).toBe(1);
  });

  it("does not accept a sign-off line in the middle of a word or with no email", () => {
    const base = commit("base");
    const head = commit("feat: x\n\nNot-Signed-off-by: Ada Dev <ada@example.com>\nSigned-off-by: Ada Dev");
    expect(check(base, head).code).toBe(1);
  });

  it("exempts bot authors", () => {
    const base = commit("base");
    const head = commit("chore(deps): bump", "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>");
    const r = check(base, head);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("skip");
  });
});
