/**
 * The notes that Claude Code keeps for a project (MEMORY.md) are found from the folder of that project,
 * in every place that uses them, and those of another project are never used. NEXUS: GoPMO 1.18.7.7.17.
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import * as nodeOs from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("os", async (original) => {
  const os = await original<typeof import("os")>();
  return { ...os, homedir: () => home.dir, default: { ...os, homedir: () => home.dir } };
});
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return { ...os, homedir: () => home.dir, default: { ...os, homedir: () => home.dir } };
});

import { ClaudeCodeAdapter } from "../../adapters/claude-code";
import { createGovernanceRoutes } from "../../server/routes/governance";
import type { RouteContext } from "../../server/route-context";
import { getAllIntelligenceCards } from "../../utils/intelligence-parser";
import { getIntelligenceContext } from "../../utils/intelligence-injector";
import { claudeMemoryPath, readNotes } from "../claude-memory";

let base: string;
let project: string;
const notes = (word: string) => `# Memory\n\n## Rules\n\n### Rule ${word}\nYou must wrap ${word} in brown paper before it leaves the shop.\n`;
/** Notes in the folder that Claude Code uses for a path: every other character becomes "-". */
const keep = (name: string, word: string, at = path.join(home.dir, ".claude")) => {
  const dir = path.join(at, "projects", name, "memory");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "MEMORY.md"), notes(word));
};
const nameOf = (folder: string) => folder.replace(/[^A-Za-z0-9]/g, "-");

async function card(root: string): Promise<string> {
  const app = express();
  app.use("/", createGovernanceRoutes({ projectRoot: root } as unknown as RouteContext));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  try {
    return await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/memory-insights`)).text();
  } finally {
    server.close();
  }
}
const PLACES: Record<string, (root: string) => Promise<string>> = {
  "the prompt of an agent": (projectRoot) => getIntelligenceContext({ projectRoot, minPriority: "low" }),
  "the Intelligence view": async (root) => JSON.stringify(await getAllIntelligenceCards(root)),
  "the Memory card": card,
  "the Claude Code adapter": async (root) => {
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      return JSON.stringify(await new ClaudeCodeAdapter().getMemory());
    } finally {
      cwd.mockRestore();
    }
  },
};

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(nodeOs.tmpdir(), "claude-memory-")));
  home.dir = path.join(base, "home");
  project = path.join(base, "work", "my_shop.v2");
  fs.mkdirSync(project, { recursive: true });
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(base, { recursive: true, force: true });
});

describe.each(Object.entries(PLACES))("%s", (_place, read) => {
  it("uses the notes of the open project", async () => {
    keep(nameOf(project), "BREAD");
    expect(await read(project)).toContain("BREAD");
  });

  it.each(["my_shop.v2", "shop"])("uses nobody else's when the project has none: %s", async (name) => {
    project = path.join(base, "work", name);
    fs.mkdirSync(project, { recursive: true });
    keep("-home-axw-projects-NXTG-Forge-v3", "OURS");
    keep("-somewhere-nxtg-forge-app", "FORGE");
    keep(`${nameOf(project)}-old`, "LONGER");
    keep(nameOf(path.join(base, "else", name)), "SAMENAME");
    keep(nameOf(path.dirname(project)), "PARENT");
    expect(await read(project)).not.toMatch(/OURS|FORGE|LONGER|SAMENAME|PARENT/);
  });

  it("follows Claude Code's own configuration folder", async () => {
    const config = path.join(base, "config");
    vi.stubEnv("CLAUDE_CONFIG_DIR", config);
    keep(nameOf(project), "BREAD", config);
    keep(nameOf(project), "OLDHOME");
    const text = await read(project);
    expect(text).toContain("BREAD");
    expect(text).not.toContain("OLDHOME");
  });
});

describe("the folder", () => {
  it("is that of the real path, also when the project is opened through a link", async () => {
    const link = path.join(base, "link");
    fs.symlinkSync(project, link);
    const expected = path.join(home.dir, ".claude", "projects", nameOf(project), "memory", "MEMORY.md");
    expect(await claudeMemoryPath(link)).toBe(expected);
    expect(await claudeMemoryPath(`${project}/`)).toBe(expected);
  });

  it("is none when the configuration folder is relative, because that depends on who asks", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", "config");
    expect(await claudeMemoryPath(project)).toBeNull();
  });

  it("no fixed folder of ours stands in the code", () => {
    const root = path.resolve(__dirname, "../..");
    const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.|__tests__/.test(f));
    expect(files.length).toBeGreaterThan(200);
    expect(files.filter((f) => /home[-/]axw/.test(fs.readFileSync(path.join(root, f), "utf-8")))).toEqual([]);
  });
});

it("the Memory card shows the items of a plain list too, but not those below a ### heading", async () => {
  keep(nameOf(project), "X");
  fs.writeFileSync((await claudeMemoryPath(project))!, "# Memory\n\n- [Opening hours](hours.md) — from 7\n\n## Rules\n### Paper\n- brown\n## Decisions\n- no plastic\n");
  expect((JSON.parse(await card(project)) as { data: object }).data).toMatchObject({
    hasMemory: true,
    totalRules: 1,
    totalDecisions: 1,
    sections: [
      { title: "Notes", items: ["Opening hours — from 7"] },
      { title: "Rules", items: ["Paper"] },
      { title: "Decisions", items: ["no plastic"] },
    ],
  });
});

// NEXUS: GoPMO 1.18.7.7.23. Three readers with rules of their own left out different notes of the same file.
describe("the prompt, the view and the card have the same notes", () => {
  it.each([
    ["a list alone", "- BREAD goes into brown paper\n- SHOES go into boxes\n", ["BREAD", "SHOES"]],
    ["a title and a list", "# Memory\n\n- [BREAD](bread.md) — brown paper\n* SHOES in boxes\n", ["BREAD", "SHOES"]],
    ["a numbered list", "# Memory\n\n1. BREAD first\n2) SHOES second\n", ["BREAD", "SHOES"]],
    ["sentences without a list", "# Memory\n\nBREAD goes into brown paper.\n\nSHOES go into boxes.\n", ["BREAD", "SHOES"]],
    ["short notes", "## Bread\n- BREAD\n## Shoes\nSHOES\n", ["BREAD", "SHOES"]],
    ["a list before the first section", "- BREAD is dry\n\n## More\n- SHOES are clean\n", ["BREAD", "SHOES"]],
    ["### without a ## above", "### BREAD\n- in brown paper\n### SHOES\n", ["BREAD", "SHOES"]],
    ["### below a list", "## Rules\n- BREAD is dry\n### SHOES\nIn boxes.\n", ["BREAD", "SHOES"]],
    ["a # in code", "## Rules\n- BREAD is dry\n```\n## not a heading\n```\n- SHOES are clean\n", ["BREAD", "SHOES"]],
    ["line ends of Windows", "# Memory\r\n\r\n## Rules\r\n- BREAD is dry\r\n### SHOES\r\nIn boxes.\r\n", ["BREAD", "SHOES"]],
    ["a second title", "# One\n## Rules\n- BREAD is dry\n# Two\n- SHOES are clean\n", ["BREAD", "SHOES"]],
  ])("%s", async (_shape, text, words) => {
    keep(nameOf(project), "X");
    fs.writeFileSync((await claudeMemoryPath(project))!, text);
    for (const [place, read] of Object.entries(PLACES).slice(0, 3)) {
      const shown = await read(project);
      expect([place, words.filter((word) => !shown.includes(word))]).toEqual([place, []]);
    }
  });

  it("four short sentences in one section, and none is cut in silence", async () => {
    keep(nameOf(project), "X");
    fs.writeFileSync((await claudeMemoryPath(project))!, "## Packing\n- Use bags.\n- Use tape.\n- Use string.\n- Use BREAD boxes.\n\n## Long\n" + "One sentence of some length. ".repeat(10));
    for (const read of Object.values(PLACES).slice(0, 3)) expect(await read(project)).toContain("BREAD");
    const cards = (await getAllIntelligenceCards(project)).cards;
    expect(cards.find(({ title }) => title === "Long")?.content).toMatch(/\.\.\.$/);
  });

  it("a very long file breaks none of them", async () => {
    keep(nameOf(project), "X");
    fs.writeFileSync((await claudeMemoryPath(project))!, "- x\n".repeat(160_000));
    expect((JSON.parse(await card(project)) as { data: object }).data).toMatchObject({ sections: [{ title: "Notes", more: 159_995 }] });
    const cards = (await getAllIntelligenceCards(project)).cards;
    expect([cards.length, cards.at(-1)?.content]).toEqual([201, "159800 more notes are in the file."]);
    expect(await getIntelligenceContext({ projectRoot: project, minPriority: "low" })).toContain("LEARNING: x");
  });

  it("a hundred thousand headings do not stop the server", async () => {
    keep(nameOf(project), "X");
    fs.writeFileSync((await claudeMemoryPath(project))!, "### x\n".repeat(100_000));
    const from = performance.now();
    expect((JSON.parse(await card(project)) as { data: object }).data).toMatchObject({ sections: [{ title: "Notes", more: 99_995 }] });
    // 200 cards and one that says how many more there are: 100,000 made an answer of 19 MB.
    const cards = (await getAllIntelligenceCards(project)).cards;
    expect([cards.length, cards.at(-1)?.content]).toEqual([201, "99800 more notes are in the file."]);
    expect(await getIntelligenceContext({ projectRoot: project, minPriority: "low" })).toContain("RULE: x");
    expect(performance.now() - from).toBeLessThan(5_000);
  });

  it("and the card says how many it leaves out", async () => {
    keep(nameOf(project), "X");
    const list = (count: number) => Array.from({ length: count }, (_, at) => `- note ${at}\n`).join("");
    const text = `## Rules\n${list(8)}` + Array.from({ length: 7 }, (_, at) => `## Section ${at}\n${list(1)}`).join("");
    fs.writeFileSync((await claudeMemoryPath(project))!, text);
    const { data } = JSON.parse(await card(project)) as { data: { sections: { items: string[]; more: number }[]; moreSections: number; totalRules: number } };
    expect(data).toMatchObject({ totalRules: 8, moreSections: 2 });
    expect(data.sections.map(({ items, more }) => [items.length, more])).toEqual([[5, 3], ...Array.from({ length: 5 }, () => [1, 0])]);
  });
});

describe("readNotes", () => {
  const items = (text: string) => readNotes(text).flatMap((part) => part.items);

  it("joins the lines of one note and keeps apart what is not one", () => {
    expect(items("- a note that\n  goes on\n  - one inside\n> quoted\n\nA sentence\nthat goes on.\n**Reason:** its own\nState: its own too\n")).toEqual([
      "a note that goes on",
      "one inside quoted",
      "A sentence that goes on.",
      "Reason: its own",
      "State: its own too",
    ]);
  });

  it("takes no code, table, line or comment for a note, and has them in the text", () => {
    const text = "## A\n| a | b |\n|---|---|\n\n---\n* * *\n<!-- hidden -->\n~~~\n- code\n```\n~~~\n#### Deeper\n- kept";
    expect(readNotes(text)).toEqual([{ section: "A", block: null, items: ["kept"], text: text.slice(5) }]);
  });

  it("ends a block of code only at a row of marks that is long enough", () => {
    expect(items("````md\n- code\n```\n- code too\n````\n- a note\n```js\n```not the end\n- code again\n```\n- another\n\n```npm test```\n- the last")).toEqual(["a note", "another", "```npm test```", "the last"]);
  });

  it("is quick with marks that belong to nothing", () => {
    const from = performance.now();
    for (const odd of ["[", "**", "[a](", "- ", "> ", "# ", "`"]) readNotes(`${odd.repeat(Math.floor(2000 / odd.length))}\n`.repeat(3000));
    expect(performance.now() - from).toBeLessThan(1500);
  });

  it("has nothing for a file without notes", () => {
    for (const text of ["", "\n\n", "# Memory\n", "## Empty\n\n## Also empty\n"]) expect(readNotes(text)).toEqual([]);
  });
});

describe("what an agent gets from the notes", () => {
  const prompt = async (text: string, options = {}) => {
    keep(nameOf(project), "X");
    fs.writeFileSync((await claudeMemoryPath(project))!, text);
    return (await getIntelligenceContext({ projectRoot: project, minPriority: "low", ...options })).split("\n").slice(1, -1);
  };

  it("lines of a plain list, which is what Claude Code writes, without the link targets", async () => {
    expect(await prompt("# Memory\n\n- [Opening hours](hours.md) — the shop opens at 7\n* Flour must stay dry\n\n## Notes\n\n  - Ana bakes on Mondays\n")).toEqual([
      "- LEARNING: Flour must stay dry [critical]",
      "- LEARNING: Opening hours — the shop opens at 7 [low]",
      "- LEARNING: Ana bakes on Mondays [low]",
    ]);
  });

  it("each line once, no code, and the lines of a rule only with the rule", async () => {
    expect(await prompt("## Rules\n### Paper\n- You must use brown paper\n\n## Notes\n- Decision: no plastic\n```\n- not a note\n```\n- \n")).toEqual([
      "- RULE: Paper: You must use brown paper [critical]",
      "- DECISION: Decision: no plastic [high]",
    ]);
  });
});
