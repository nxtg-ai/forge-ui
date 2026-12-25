/**
 * git in a project, for what forge-ui asks by itself (the status it shows).
 *
 * git starts programs that the repository's own .git/config names, for as little as a status. A clone
 * does not bring that file, but an archive, a copied folder or a bare repository inside a clone can.
 * So git runs here only like this:
 *
 * - What can start a program and has a fixed name is switched off on the command line.
 * - The project's config is read first, which starts nothing. When it names a program that cannot be
 *   switched off like that (a filter can have any name) and that the user's own config does not name
 *   with the same value, git is not run and GitNotMeasuredError says so.
 * - A repository without a .git entry (a bare one that lies in the project) is not used.
 * - Submodules are not looked into, since each has a config of its own; nothing is fetched.
 * - git is the one on PATH, never one in the project, and gets a small environment (tool-env.ts).
 *
 * NEXUS: GoPMO 1.18.7.7.13.
 */
import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { findProgram, toolEnv } from "./tool-env";

const execFileAsync = promisify(execFile);

const TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/** git was not run here, and `message` says why in words for the person at the dashboard. */
export class GitNotMeasuredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitNotMeasuredError";
  }
}

const OFF: [string, string][] = [
  ["core.fsmonitor", ""], // empty, not "false": git before 2.36 takes any text as a program
  ["core.hooksPath", os.devNull],
  ["log.showSignature", "false"],
  ["protocol.allow", "never"],
  ["safe.bareRepository", "explicit"],
  ["submodule.recurse", "false"],
  ["diff.ignoreSubmodules", "dirty"],
];
const SWITCHES = ["--no-pager", "--no-optional-locks", ...OFF.flatMap(([key, value]) => ["-c", `${key}=${value}`])];

/** For the commands that compare files. */
const COMPARE = ["--ignore-submodules=dirty"];
const DIFF = [...COMPARE, "--no-ext-diff", "--no-textconv"];

const QUIET = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  // A partial clone fetches a missing object by itself, over a transport that can be a program.
  // GIT_NO_LAZY_FETCH needs git 2.44; allowing no transport works in every version.
  GIT_NO_LAZY_FETCH: "1",
  GIT_ALLOW_PROTOCOL: "none",
};

/**
 * The same switches as variables, for a program that forge-ui starts by itself in a project and that
 * starts git there: the orchestrator and the governance server, which can be an older version. They
 * reach every git below it. The documented variables need git 2.31, the other one is what git -c
 * itself hands on, in every version.
 */
export function gitSwitchEnv(): Record<string, string> {
  return {
    ...QUIET,
    npm_config_update_notifier: "false", // see toolEnv
    GIT_CONFIG_COUNT: String(OFF.length),
    ...Object.fromEntries(OFF.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
    GIT_CONFIG_PARAMETERS: OFF.map(([key, value]) => `'${key}=${value}'`).join(" "),
  };
}

/** Settings that name a program, but one that the calls here cannot reach or that SWITCHES turn off. */
const OUT_OF_REACH = [
  /^core\.(fsmonitor|hookspath|sshcommand|gitproxy|editor|askpass|pager|alternaterefscommand)$/,
  /^(alias|pager|credential|merge|mergetool|difftool|trailer|browser|man|tar|uploadpack|receive|gui|guitool|sendemail|sequence|interactive|gpg)\./,
  /^(advice|gitflow|hooks)\./, // git runs nothing from these
  /^remote\..*\.(uploadpack|receivepack|vcs|proxy)$/,
  /^submodule\..*\.update$/,
];

/** Reached by a plain git diff only; DIFF turns them off here, but not for a helper's own git. */
const DIFF_PROGRAMS = /^diff\.(external|.*\.(command|textconv))$/;

const PROGRAM_WORDS = ["clean", "smudge", "process", "command", "cmd", "program", "exec", "helper", "hook", "textconv", "driver"];

/** A setting that names a program, by its last word, or by a value that git would hand to a shell. */
function namesProgram(key: string, value: string): boolean {
  if (OUT_OF_REACH.some((pattern) => pattern.test(key))) return false;
  const last = key.slice(key.lastIndexOf(".") + 1);
  return key.startsWith("hook.") || value.startsWith("!") || PROGRAM_WORDS.some((word) => last.includes(word));
}

class NoGitError extends Error {}

async function runGit(root: string, args: string[]): Promise<string> {
  const git = findProgram(root, "git");
  if (!git) throw new NoGitError("git is not installed");
  const { stdout } = await execFileAsync(
    git,
    [...SWITCHES, ...args],
    { cwd: root, env: toolEnv(root, [], QUIET), encoding: "utf-8", timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
  );
  return stdout;
}

/**
 * Refuse a folder whose repository git would find without a .git entry. git looks upwards from the
 * folder and takes the first one that is a repository or has .git; only the second is a work tree
 * somebody checked out. safe.bareRepository does the same from git 2.38 on.
 */
function refuseBareRepository(root: string): void {
  const isFolder = (file: string) => {
    try {
      return statSync(file).isDirectory();
    } catch {
      return false;
    }
  };
  for (let folder = path.resolve(root); ; folder = path.dirname(folder)) {
    if (existsSync(path.join(folder, ".git"))) return;
    if (existsSync(path.join(folder, "HEAD")) && isFolder(path.join(folder, "objects")) && isFolder(path.join(folder, "refs"))) {
      throw new GitNotMeasuredError("Not measured: this folder is a bare git repository.");
    }
    if (path.dirname(folder) === folder) return;
  }
}

type Setting = { key: string; value: string };
const setting = (text: string): Setting => {
  const newline = text.indexOf("\n");
  return newline < 0 ? { key: text, value: "" } : { key: text.slice(0, newline), value: text.slice(newline + 1) };
};

/** All settings that count in a project: those of the person, and the others. Reading them starts nothing. */
async function readSettings(root: string): Promise<{ person: Setting[]; own: Setting[] }> {
  const list = (...which: string[]) => runGit(root, ["config", "--list", "--includes", "--null", ...which]);
  let scoped: string;
  try {
    scoped = await list("--show-scope");
  } catch (error) {
    if ((error as { code?: unknown }).code !== 129) throw error;
    // git before 2.26 does not know the scope: then everything that the person's files do not say is the project's.
    const files = await Promise.all(["--system", "--global"].map((which) => list(which).catch(() => "")));
    const texts = files.flatMap((file) => file.split("\0")).filter(Boolean);
    const own = (await list()).split("\0").filter((text) => text && !texts.includes(text));
    return { person: texts.map(setting), own: own.map(setting) };
  }
  // "scope\0key\nvalue\0"; an included file carries the scope of the file that includes it.
  const parts = scoped.split("\0");
  const result: { person: Setting[]; own: Setting[] } = { person: [], own: [] };
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] === "global" || parts[i] === "system") result.person.push(setting(parts[i + 1]));
    else if (parts[i] !== "command") result.own.push(setting(parts[i + 1]));
  }
  return result;
}

/** Refuse a project whose own config names a program that SWITCHES do not turn off. */
async function refuseOwnPrograms(root: string, alsoDiff = false): Promise<void> {
  const { person, own } = await readSettings(root);
  const found = own.some(
    ({ key, value }) =>
      (DIFF_PROGRAMS.test(key) ? alsoDiff : namesProgram(key, value)) &&
      !person.some((p) => p.key === key && p.value === value),
  );
  if (found) throw new GitNotMeasuredError("Not measured: this project's git settings start programs.");
}

/**
 * Whether forge-ui may start a helper by itself that runs git in the project: not where forge-ui's own
 * git would refuse, since gitSwitchEnv cannot turn those settings off either.
 */
export async function mayStartHelper(root: string): Promise<boolean> {
  try {
    refuseBareRepository(root);
    await refuseOwnPrograms(root, true);
    return true;
  } catch (error) {
    return error instanceof NoGitError; // without git a helper starts none
  }
}

/** The output of one git command in a project. Throws GitNotMeasuredError when git must not run there. */
export async function projectGit(root: string, command: "status" | "log" | "diff" | "branch" | "rev-list", ...args: string[]): Promise<string> {
  refuseBareRepository(root);
  await refuseOwnPrograms(root);
  const guard = command === "diff" ? DIFF : command === "status" ? COMPARE : [];
  return runGit(root, [command, ...guard, ...args]);
}

export interface ProjectGitStatus {
  /** "HEAD" when no branch is checked out. */
  branch: string;
  ahead: number;
  behind: number;
  /** Whether the branch follows one of a remote. Without that, ahead and behind are not known. */
  followsRemote: boolean;
  staged: number;
  modified: number;
  untracked: number;
}

/** Counts only: no file name leaves this function. */
export async function projectGitStatus(root: string): Promise<ProjectGitStatus> {
  const result: ProjectGitStatus = { branch: "unknown", ahead: 0, behind: 0, followsRemote: false, staged: 0, modified: 0, untracked: 0 };
  const records = (await projectGit(root, "status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z")).split("\0");
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.startsWith("# branch.head ")) {
      const head = record.slice("# branch.head ".length);
      result.branch = head === "(detached)" ? "HEAD" : head;
    } else if (record.startsWith("# branch.ab ")) {
      const match = /\+(\d+) -(\d+)/.exec(record);
      if (match) [result.ahead, result.behind, result.followsRemote] = [Number(match[1]), Number(match[2]), true];
    } else if (record.startsWith("? ")) {
      result.untracked++;
    } else if (/^[12u] /.test(record)) {
      // "1 XY ...": X is the index, Y the work tree, "." is unchanged.
      if (record[2] !== ".") result.staged++;
      if (record[3] !== ".") result.modified++;
      if (record[0] === "2") i++; // a rename is followed by its old name
    }
  }
  return result;
}
