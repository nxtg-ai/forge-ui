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

/** One "##" section or one "###" block of the notes, or what stands above the first of them. */
export interface NotePart {
  /** The words of the "##" above. Null when there is none, which is how Claude Code writes most files. */
  section: string | null;
  /** The words of the "###", or null. */
  block: string | null;
  /** Its list items and paragraphs, one text each, with links and bold words as plain words. No code, no tables. */
  items: string[];
  /** All that stands below the heading, as it was written. */
  text: string;
}

/** More of one line than any of the three shows. The patterns below would be slow on a line without end. */
const LINE_LENGTH = 2000;
const plainWords = (text: string) => text.replace(/\[([^[\]]*)\]\([^()]*\)/g, "$1").replace(/\*\*(.+?)\*\*/g, "$1").trim();

/**
 * The notes of a MEMORY.md in their parts. The one reader of that file: the Memory card, the
 * Intelligence view and the prompt of an agent all start from here, so none can miss what another has.
 */
export function readNotes(markdown: string): NotePart[] {
  const parts: NotePart[] = [];
  let part: NotePart = { section: null, block: null, items: [], text: "" };
  let lines: string[] = [];
  let fence: string | null = null;
  /** The line before belongs to an item, so a plain line goes on with it. */
  let open = false;
  const begin = (section: string | null, block: string | null) => {
    part.text = lines.join("\n").trim();
    parts.push(part);
    part = { section, block, items: [], text: "" };
    lines = [];
    open = false;
  };

  for (const whole of markdown.split(/\r?\n/)) {
    const line = whole.slice(0, LINE_LENGTH);
    // A longer row of marks ends a block, a shorter one is a part of the code in it.
    const [, mark, rest] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    const turns = fence === null ? mark?.[0] !== "`" || !rest.includes("`") : mark?.startsWith(fence) && rest.trim() === "";
    if (mark && turns) {
      fence = fence === null ? mark : null;
      lines.push(whole);
      open = false;
      continue;
    }
    const heading = fence === null ? /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line) : null;
    if (heading && heading[1].length <= 3) {
      const words = plainWords(heading[2]);
      // "#" is the title of the file. What follows a second one belongs to no section before it.
      if (heading[1].length === 1) begin(null, null);
      else if (heading[1].length === 2) begin(words, null);
      else begin(part.section, words);
      continue;
    }
    lines.push(whole);
    if (fence !== null) continue;
    const item = /^\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    const words = plainWords(item ? item[1] : line.replace(/^\s*(?:>\s*)+/, ""));
    if (heading || !words || /^(\||<!--|([-*_])(\s*\2){2,}$)/.test(words) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) open = false;
    // A line such as "**Reason:** …" starts a note of its own, although no blank line stands before it.
    else if (!item && open && !/^(\*\*[^*]+:|[A-Z][\w ]{0,30}: )/.test(line.trim())) part.items[part.items.length - 1] += ` ${words}`;
    else {
      part.items.push(words);
      open = true;
    }
  }
  begin(null, null);
  return parts.filter(({ block, text }) => block !== null || text !== "");
}
