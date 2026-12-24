/**
 * Which of a project's packages have a newer version, asked without the project's own npm settings.
 *
 * npm in a project reads the project's .npmrc, which can name a registry and send it any variable of
 * the environment as a token. So npm runs in an empty private folder, with only the names and
 * version ranges from package.json, the user's own npm settings and a small environment. What is
 * installed is read from the project by forge-ui itself. Server-side only.
 *
 * NEXUS: GoPMO 1.18.7.7.13.
 */
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { MAX_LISTED_FILE_BYTES, readCapped } from "./contained-fs";
import { findProgram, npmEnv } from "./tool-env";

const TIMEOUT_MS = 30_000;
const NAME = /^(@[a-z0-9~._-]+\/)?[a-z0-9~._-]+$/i;
/** A version range or tag, or an alias of a registry package. Not a folder, an address or a git source. */
const RANGE = /^(npm:(@[a-z0-9~._-]+\/)?[a-z0-9~._-]+@)?[a-z0-9.^~<>=|*+\s-]*$/i;

export interface OutdatedPackage {
  current?: string;
  wanted?: string;
  latest?: string;
}

export interface OutdatedReport {
  outdated: Record<string, OutdatedPackage>;
  /** Packages that do not come from the user's registry, so they were not asked for. */
  notChecked: string[];
}

/** The scopes ("@x") for which the project names a registry of its own; "" stands for all others. */
async function projectRegistries(root: string): Promise<Set<string>> {
  let text: string;
  try {
    text = await readCapped(path.join(root, ".npmrc"), { maxBytes: MAX_LISTED_FILE_BYTES });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw new Error("Not checked: the project's .npmrc cannot be read.");
  }
  const scopes = text.split(/\r?\n/).map((line) => /^\s*["']?(?:(@[^:\s"']+):)?registry["']?\s*(=|$)/i.exec(line));
  return new Set(scopes.filter((m) => m !== null).map((m) => (m[1] ?? "").toLowerCase()));
}

async function installedVersion(root: string, name: string): Promise<string | undefined> {
  try {
    const file = path.join(root, "node_modules", name, "package.json");
    const { version } = JSON.parse(await readCapped(file, { maxBytes: MAX_LISTED_FILE_BYTES })) as { version?: unknown };
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined; // not installed
  }
}

function runNpmOutdated(root: string, cwd: string): Promise<string> {
  const npm = findProgram(root, "npm");
  if (!npm) return Promise.reject(new Error("Not checked: npm is not installed."));
  const windows = process.platform === "win32"; // npm is npm.cmd there, which needs a shell
  return new Promise((resolve, reject) => {
    execFile(
      windows ? `"${npm}"` : npm,
      ["outdated", "--json"],
      {
        cwd,
        env: npmEnv(root),
        encoding: "utf-8",
        timeout: TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: 16 * 1024 * 1024,
        shell: windows,
        windowsHide: true,
      },
      // npm exits with 1 when something is outdated, so only the output counts.
      (error, stdout) => (stdout.trim() || !error ? resolve(stdout) : reject(new Error("Not checked: npm gave no answer."))),
    );
  });
}

/** npm also reads the .npmrc of a workspace that it finds above its folder. */
async function refuseWorkspaceAbove(folder: string): Promise<void> {
  for (let above = await realpath(folder); path.dirname(above) !== above; above = path.dirname(above)) {
    let manifest: { workspaces?: unknown } | null;
    try {
      manifest = JSON.parse(await readCapped(path.join(above, "package.json"))) as { workspaces?: unknown } | null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      manifest = { workspaces: true }; // there is one that cannot be read
    }
    if (manifest?.workspaces) throw new Error(`Not checked: the temporary folder is inside an npm workspace (${above}).`);
  }
}

export async function npmOutdated(root: string): Promise<OutdatedReport> {
  const manifest = JSON.parse(await readCapped(path.join(root, "package.json"))) as Record<string, unknown>;
  const own = await projectRegistries(root);
  const ask = new Map<string, string>();
  const notChecked = new Set<string>();
  for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const entries = manifest[group];
    if (typeof entries !== "object" || entries === null) continue;
    for (const [name, range] of Object.entries(entries)) {
      const scope = name.startsWith("@") ? name.slice(0, name.indexOf("/")).toLowerCase() : "";
      const elsewhere = own.has("") || own.has(scope);
      if (NAME.test(name) && typeof range === "string" && RANGE.test(range) && !elsewhere) ask.set(name, range);
      else notChecked.add(name);
    }
  }
  const outdated: Record<string, OutdatedPackage> = {};
  if (ask.size > 0) {
    await refuseWorkspaceAbove(tmpdir());
    const folder = await mkdtemp(path.join(tmpdir(), "forge-npm-outdated-"));
    let answer: Record<string, OutdatedPackage & { code?: unknown }>;
    try {
      await writeFile(path.join(folder, "package.json"), JSON.stringify({ private: true, dependencies: Object.fromEntries(ask) }));
      answer = JSON.parse((await runNpmOutdated(root, folder)) || "{}");
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
    // npm reports a failure as { error: { code, summary } }; "error" can also be a package.
    if (answer.error && !ask.has("error")) throw new Error(`Not checked: npm answered ${String(answer.error.code ?? "with an error")}.`);
    for (const [key, { wanted, latest }] of Object.entries(answer)) {
      // An alias comes back as "name:target@range".
      const name = ask.has(key) ? key : key.slice(0, Math.max(key.indexOf(":"), 0));
      if (!ask.has(name)) continue;
      const current = await installedVersion(root, name);
      if (current !== latest || current !== wanted) outdated[name] = { current, wanted, latest };
    }
  }
  return { outdated, notChecked: [...notChecked].sort() };
}
