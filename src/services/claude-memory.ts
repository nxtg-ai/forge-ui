/**
 * The notes that Claude Code keeps for a project: `<config>/projects/<folder>/memory/MEMORY.md`, where
 * the folder is the project's path with every character but letters and digits as "-". The file of the
 * open project or none: there is no search, so another project's notes can never take its place.
 *
 * Server-side only. NEXUS: GoPMO 1.18.7.7.17.
 */
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";

/**
 * Claude Code's config folder: CLAUDE_CONFIG_DIR when set, else ~/.claude. Null
 * when the one that applies is not an absolute path (a relative CLAUDE_CONFIG_DIR,
 * or an empty or relative home), which would resolve inside the working folder.
 */
export function claudeConfigDir(): string | null {
  const configured = process.env.CLAUDE_CONFIG_DIR;
  if (configured) return path.isAbsolute(configured) ? configured : null;
  const home = homedir();
  return home && path.isAbsolute(home) ? path.join(home, ".claude") : null;
}

/** Where the MEMORY.md of a project is, if it has one. Null when there is no config folder to look in. */
export async function claudeMemoryPath(projectRoot: string): Promise<string | null> {
  const config = claudeConfigDir();
  if (!config) return null;
  // Claude Code names the folder after the real path, also when the project was opened through a link.
  const root = await realpath(projectRoot).catch(() => path.resolve(projectRoot));
  return path.join(config, "projects", root.replace(/[^A-Za-z0-9]/g, "-"), "memory", "MEMORY.md");
}

/** The text of a list item, with links as their words. Null for any other line. */
export function listItemText(line: string): string | null {
  const text = /^\s*[-*]\s+(.*)$/.exec(line)?.[1].replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim();
  return text || null;
}
