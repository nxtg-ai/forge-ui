// @vitest-environment node
/**
 * The branch `stable` is the install line that names no version: it moves with a public, full release,
 * only forward, and with nothing else. NEXUS: DIRECTIVE-NXTG-20261227-01, GoPMO 1.18.7.7.16.
 *
 * Runs .github/scripts/move-stable.sh against a real git repository; only `gh` is a stand-in.
 */
import { execFileSync, spawnSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.unmock("fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, ".github/scripts/move-stable.sh");
let dir: string;
let at: Record<string, string>;

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: path.join(dir, "work"), encoding: "utf-8" }).trim();
const stable = () => git("ls-remote", "origin", "refs/heads/stable").split("\t")[0];
const release = (version: string, state: string) => fs.writeFileSync(path.join(dir, `v${version}.txt`), state);
const move = (version: string) => {
  const env = { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r" };
  const { status, stdout } = spawnSync("bash", [SCRIPT, version], { cwd: path.join(dir, "work"), env, encoding: "utf-8" });
  return { status, stdout };
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-move-stable-"));
  fs.mkdirSync(path.join(dir, "bin"));
  // gh api repos/o/r/releases/tags/<tag> --jq ...: what GitHub says about that release, or a 404
  fs.writeFileSync(path.join(dir, "bin/gh"), `#!/bin/sh\ncat "${dir}/\${2##*/}.txt" 2>/dev/null || exit 1\n`, { mode: 0o755 });
  execFileSync("git", ["init", "-q", "--bare", path.join(dir, "origin")]);
  execFileSync("git", ["init", "-q", "-b", "main", path.join(dir, "work")]);
  git("remote", "add", "origin", path.join(dir, "origin"));
  at = {};
  for (const version of ["1.0.0", "1.1.0", "1.2.0"]) {
    git("commit", "-q", "--allow-empty", "-m", version);
    git("tag", "-a", `v${version}`, "-m", version);
    at[version] = git("rev-parse", "HEAD");
    release(version, "draft=false prerelease=false");
  }
  git("push", "-q", "origin", "main", "--tags");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("move-stable.sh", () => {
  it("makes the branch, moves it forward, and leaves it for an older release", () => {
    expect([move("1.0.0").status, stable()]).toEqual([0, at["1.0.0"]]);
    expect([move("1.2.0").status, stable()]).toEqual([0, at["1.2.0"]]);
    const older = move("1.1.0");
    expect([older.status, stable()]).toEqual([0, at["1.2.0"]]);
    expect(older.stdout).toContain("v1.1.0 is older");
    expect(move("1.2.0").stdout).toContain("already at v1.2.0");
  });

  it.each([
    ["a pre-release", "1.2.0", "draft=false prerelease=true"],
    ["a draft", "1.2.0", "draft=true prerelease=false"],
    ["a tag without a release", "1.2.0", null],
    ["a version with a suffix", "1.2.0-rc.1", "draft=false prerelease=false"],
    ["a version without a tag", "9.9.9", "draft=false prerelease=false"],
  ])("ends red and moves nothing for %s", (_name, version, state) => {
    move("1.0.0");
    if (state === null) fs.rmSync(path.join(dir, `v${version}.txt`));
    else release(version, state);
    const { status, stdout } = move(version);
    expect([status, stable()]).toEqual([1, at["1.0.0"]]);
    expect(stdout).toContain("::error::stable was not moved");
  });

  it("never gives up commits that the branch has and the release has not", () => {
    git("checkout", "-q", "-b", "side", at["1.0.0"]);
    git("commit", "-q", "--allow-empty", "-m", "by hand");
    git("push", "-q", "origin", "side:refs/heads/stable");
    const before = stable();
    expect([move("1.2.0").status, stable()]).toEqual([1, before]);
  });
});

describe("deploy.yml", () => {
  const { jobs } = yaml.load(fs.readFileSync(path.join(ROOT, ".github/workflows/deploy.yml"), "utf-8")) as {
    jobs: Record<string, { needs?: string | string[]; if?: string; permissions?: object; steps: { run?: string }[] }>;
  };

  it("moves the branch in one job, after the release, and not on a dry run or for a pre-release", () => {
    const moving = Object.entries(jobs).filter(([, job]) => job.steps.some(({ run }) => run?.includes("move-stable.sh")));
    expect(moving.map(([name]) => name)).toEqual(["move-stable"]);
    const [[, job]] = moving;
    expect(job.needs).toContain("release");
    expect(job.if).toBe("${{ !inputs.dry_run && !inputs.prerelease && !contains(needs.build.outputs.version, '-') }}");
    expect(job.if).not.toMatch(/always|failure|cancelled/);
    expect(job.permissions).toEqual({ contents: "write" });
    expect(jobs.release.if).toBe("${{ !inputs.dry_run }}");
  });
});
