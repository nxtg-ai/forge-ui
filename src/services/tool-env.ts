/**
 * What a program that forge-ui starts by itself in a project may see and which file it is.
 *
 * git, npm and the governance server run in a folder that may be someone else's. They get the few
 * variables they need to work, never the server's whole environment: that can hold the dashboard's
 * secret, model keys and tokens. Server-side only.
 *
 * NEXUS: GoPMO 1.18.7.7.13.
 */
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { devNull, homedir } from "node:os";
import * as path from "node:path";

const WINDOWS = process.platform === "win32";

const PASSED = new Set([
  "HOME", "USER", "LOGNAME", "LANG", "LANGUAGE", "TZ", "TMPDIR", "TMP", "TEMP",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
  // Windows programs do not start without these.
  "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
  "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
]);

/** Where the person's settings are. One inside the project, or relative to it, would be the project's. */
const SETTINGS = new Set([
  "HOME", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM",
  "NPM_CONFIG_USERCONFIG", "NPM_CONFIG_GLOBALCONFIG", "NPM_CONFIG_PREFIX",
]);

/** What the version managers need, whose npm is a small program that looks for the real one. */
const VERSION_MANAGERS = /^(NVM|VOLTA|ASDF|MISE|FNM|COREPACK)_/;
/** What npm itself reads. */
const NPM = /^(NPM_CONFIG_.+|NPM_TOKEN|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR)|(HTTPS?|ALL|NO)_PROXY)$/;

const real = (file: string): string => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};
const contains = (folder: string, file: string) => {
  const rest = path.relative(folder, file);
  return rest === "" || (!path.isAbsolute(rest) && rest.split(path.sep)[0] !== "..");
};

/**
 * Whether a path belongs to the project. When the project is the person's home folder, or a folder
 * above it, everything of the person lies in it and it is their own.
 */
function isOfProject(root: string, file: string): boolean {
  const folder = real(root);
  return !contains(folder, real(homedir())) && contains(folder, real(file));
}

/**
 * The folders of PATH that cannot bring a program of the project: no relative ones, none inside it,
 * and no node_modules, which npm start puts there for the folder it starts in and all above it.
 * Never empty: with an empty PATH a shell looks in the folder it runs in.
 */
export function programPath(root: string): string {
  const folders = (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter((folder) => path.isAbsolute(folder) && !folder.split(/[\\/]/).includes("node_modules") && !isOfProject(root, folder));
  return folders.join(path.delimiter) || devNull;
}

/** The small environment for a program in `root`, with `extra` names from the server's own and `set` values on top. */
export function toolEnv(root: string, extra: readonly string[] | ((name: string) => boolean) = [], set: Record<string, string> = {}): NodeJS.ProcessEnv {
  const names = typeof extra === "function" ? [] : extra.map((name) => name.toUpperCase());
  const also = typeof extra === "function" ? extra : (name: string) => names.includes(name);
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    const upper = name.toUpperCase();
    if (upper === "FORGE_UI_SECRET" || (!PASSED.has(upper) && !upper.startsWith("LC_") && !VERSION_MANAGERS.test(upper) && !also(upper))) continue;
    if (SETTINGS.has(upper.replaceAll("-", "_")) && value && !(path.isAbsolute(value) && !isOfProject(root, value))) continue;
    env[name] = value;
  }
  return {
    ...env,
    PATH: programPath(root),
    // npm looks for a newer npm by itself, at the registry that the project's .npmrc names.
    npm_config_update_notifier: "false",
    // On Windows a shell looks in its folder before PATH unless this is set.
    ...(WINDOWS ? { NoDefaultCurrentDirectoryInExePath: "1" } : {}),
    ...set,
  };
}

/**
 * The environment for an npm that asks a registry, only for a folder without the project's .npmrc: with
 * the person's own npm settings, and the variables that their own .npmrc names. In the project itself,
 * its .npmrc could name them too.
 */
export function npmEnv(root: string): NodeJS.ProcessEnv {
  const small = toolEnv(root, (name) => NPM.test(name));
  const setting = Object.entries(small).find(([name]) => /^npm_config_userconfig$/i.test(name))?.[1];
  const home = small.HOME ?? small.USERPROFILE;
  let own = "";
  try {
    if (setting || home) own = readFileSync(setting ?? path.join(home!, ".npmrc"), "utf-8");
  } catch {
    // no settings of the person's own
  }
  const named = new Set([...own.matchAll(/\$\{([^}?]+)\??\}/g)].map((match) => match[1].toUpperCase()));
  return toolEnv(root, (name) => NPM.test(name) || named.has(name));
}

/** The server's environment without the dashboard's secret, for the project's own tools that a person starts. */
export function envWithoutSecret(): NodeJS.ProcessEnv {
  // By name in any case: on Windows a variable is found under every spelling, but a copy is not.
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "FORGE_UI_SECRET"));
}

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false; // not here
  }
}

/** The absolute path of a program on PATH, or null. Never one of the project. */
export function findProgram(root: string, name: string): string | null {
  const endings = WINDOWS ? (process.env.PATHEXT ?? ".EXE;.CMD").split(";") : [""];
  for (const folder of programPath(root).split(path.delimiter).filter(Boolean)) {
    for (const ending of endings) {
      const file = path.join(folder, name + ending);
      if (isProgram(file)) return file;
    }
  }
  return null;
}

/**
 * How to start npm without a shell: the program and what comes before npm's own arguments, or null when
 * it is not installed. On Windows npm is npm.cmd, which only a shell can start; it does nothing but start
 * the JS file that lies beside it, so node starts that file here.
 */
export function npmStart(root: string, windows = WINDOWS): { file: string; first: string[] } | null {
  const npm = findProgram(root, "npm");
  if (!npm || !windows || /\.(exe|com)$/i.test(npm)) return npm ? { file: npm, first: [] } : null;
  const script = path.join(path.dirname(npm), "node_modules", "npm", "bin", "npm-cli.js");
  return existsSync(script) ? { file: process.execPath, first: [script] } : null;
}

/**
 * The environment to run a tool that the project has installed, or null when it is not. The tool's folder
 * comes first in PATH, as npm run does it, so a command names the tool and no path becomes part of a shell
 * line. The tool is looked for like npx does, in node_modules/.bin of the folder and of the folders above
 * it, but it is never fetched: npx would ask the registry that the project names and run what that sends.
 */
export function installedToolEnv(root: string, name: string): NodeJS.ProcessEnv | null {
  for (let folder = path.resolve(root); ; folder = path.dirname(folder)) {
    const bin = path.join(folder, "node_modules", ".bin");
    // A folder with the separator in its name cannot stand in PATH; another tool would be found instead.
    if (isProgram(path.join(bin, WINDOWS ? `${name}.cmd` : name)) && !bin.includes(path.delimiter)) {
      const env = envWithoutSecret();
      const key = Object.keys(env).find((variable) => variable.toUpperCase() === "PATH") ?? "PATH";
      return { ...env, [key]: [bin, env[key]].filter(Boolean).join(path.delimiter) };
    }
    if (path.dirname(folder) === folder) return null;
  }
}
