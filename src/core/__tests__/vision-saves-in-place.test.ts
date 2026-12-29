/**
 * A save changes what the person saved, in the file as it is on disk now, and nothing else: not a
 * section forge-ui does not know, not what a git pull brought, not a file it cannot read.
 *
 * NEXUS: GoPMO 1.18.7.7.22.
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import express from "express";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { visionToMarkdown, emptyVision } from "../vision/serializer";
import { VisionManager } from "../vision";
import type { RouteContext } from "../../server/route-context";
import { createVisionRoutes } from "../../server/routes/features/vision";

const FRONT = "---\nversion: 1.0\ncreated: 2026-12-01T00:00:00.000Z\nupdated: 2026-12-01T00:00:00.000Z\n---\n\n";
const event = (id: string) => ({ id, timestamp: "2026-12-01T00:00:00.000Z", type: "updated", actor: "user", data: {}, newVersion: "1.1" });

let dir: string;
let manager: VisionManager;
const file = (name: string) => path.join(dir, ".claude", name);
const put = (name: string, text: string) => fs.writeFileSync(file(name), text);
const vision = () => fs.readFileSync(file("VISION.md"), "utf-8");
const history = () => (JSON.parse(fs.readFileSync(file("vision-events.json"), "utf-8")) as { id: string }[]).map((e) => e.id);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-in-place-"));
  fs.mkdirSync(path.join(dir, ".claude"));
  manager = new VisionManager(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

// NEXUS: GoPMO 1.18.7.7.47.
describe("a file that cannot be read", () => {
  const why = (text: string) => {
    put("VISION.md", text);
    return manager.loadVision().then(() => "it was read", (error: Error) => error.message);
  };

  it("is named with each line that is wrong, and without its text", async () => {
    const goals = "## Mission\nMine\n\n## Strategic Goals\n1. [Open the bar] - Priority: High, Deadline: next summer\n2. [Sell shoes] - Deadline: 2026-12-31\n";
    const text = `${FRONT.replace(/updated: .*/, "updated: yesterday evening")}${goals}`;
    const message = await why(text);
    expect(message).toMatch(/^forge-ui cannot read \.claude\/VISION\.md\. Line 4 \("updated"\) .*2026-12-31\. Line 11 has a deadline .* Nothing in the file was changed\.$/);
    expect(message).not.toMatch(/yesterday|summer|Invalid|expected|\{/);
    expect(vision()).toBe(text);
    expect(await why(text.replaceAll("\n", "\r\n"))).toBe(message);
  });

  it("is read when the word stands somewhere else, or the date is right", async () => {
    expect(await why(`${FRONT}## Mission\n1. [Not a goal] - Deadline: next summer\n`)).toBe("it was read");
    expect(await why("## Mission\ncreated: yesterday\n")).toBe("it was read");
    expect(await why(`${FRONT}## Strategic Goals\n1. [A] - Deadline: 2026-12-31\n`)).toBe("it was read");
  });
});

// NEXUS: GoPMO 1.18.7.7.48.
describe("the vision page after VISION.md changed on disk", () => {
  const broadcast = vi.fn();
  let server: Server;
  const ask = async () => {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    return (await answer.json()) as { data?: { mission: string } | null; error?: string };
  };

  beforeEach(async () => {
    broadcast.mockClear();
    put("VISION.md", `${FRONT}## Mission\nOriginal mission\n`);
    await manager.initialize();
    const app = express().use(createVisionRoutes({ visionSystem: manager, broadcast } as unknown as RouteContext));
    server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  it("shows the file as it is now, and tells the other windows once", async () => {
    expect((await ask()).data?.mission).toBe("Original mission");
    expect(broadcast).not.toHaveBeenCalled();

    put("VISION.md", `${FRONT}## Mission\nPulled mission\n`);
    expect((await ask()).data?.mission).toBe("Pulled mission");
    // Each window asks again when it is told. That must not tell them once more.
    await ask();
    expect(broadcast.mock.calls).toEqual([["vision.change", expect.objectContaining({ mission: "Pulled mission" })]]);
  });

  it("shows none when the file is gone, and says so when it cannot be read any more", async () => {
    fs.rmSync(file("VISION.md"));
    expect((await ask()).data).toBeNull();
    expect(broadcast.mock.calls).toEqual([["vision.change", null]]);

    put("VISION.md", FRONT.replace(/updated: .*/, "updated: yesterday"));
    expect((await ask()).error).toMatch(/^forge-ui cannot read \.claude\/VISION\.md\. Line 4/);
  });

  it("does not bring the old text back when it is asked during a save", async () => {
    const [, seen] = await Promise.all([manager.updateVision({ mission: "Saved mission" }), manager.getVision()]);
    expect(seen?.mission).toBe("Saved mission");
    expect(manager.getCurrentVision()?.mission).toBe("Saved mission");
  });

  it("shows the vision of the project that was opened while the file was read", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "vision-other-"));
    try {
      fs.mkdirSync(path.join(other, ".claude"));
      fs.writeFileSync(path.join(other, ".claude/VISION.md"), `${FRONT}## Mission\nOther mission\n`);
      const asked = manager.getVision();
      await Promise.resolve(); // the read of the first project has begun
      manager.setProjectRoot(other);
      expect((await asked)?.mission).toBe("Other mission");
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("a save after the files changed on disk", () => {
  it("keeps a pulled mission and the pulled history", async () => {
    put("VISION.md", `${FRONT}## Mission\nOriginal mission\n`);
    await manager.initialize();
    put("VISION.md", `${FRONT}## Mission\nPulled mission\n`);
    put("vision-events.json", JSON.stringify([event("pulled-event")]));

    const saved = await manager.updateVision({ currentFocus: "Dashboard focus" });

    expect(saved).toMatchObject({ mission: "Pulled mission", currentFocus: "Dashboard focus" });
    expect(vision()).toContain("Pulled mission");
    expect(history()).toHaveLength(2);
    expect(history()[0]).toBe("pulled-event");
  });

  it("writes over neither file when they cannot be read, and saves again once they are repaired", async () => {
    put("VISION.md", `${FRONT}## Mission\nMine\n`);
    await manager.initialize();
    const broken = `${FRONT.replace(/created: .*/, "created: not-a-date")}## Mission\nMine\n`;
    put("VISION.md", broken);
    put("vision-events.json", "[{unresolved conflict");

    await expect(manager.updateVision({ currentFocus: "X" })).rejects.toThrow();
    expect(vision()).toBe(broken);
    expect(fs.readFileSync(file("vision-events.json"), "utf-8")).toBe("[{unresolved conflict");

    put("VISION.md", `${FRONT}## Mission\nMine\n`);
    await manager.updateVision({ currentFocus: "First" });
    expect(fs.readFileSync(file("vision-events.json"), "utf-8")).toBe("[{unresolved conflict");
    put("vision-events.json", JSON.stringify([event("kept")]));
    await manager.updateVision({ currentFocus: "Second" });
    // The one that could not be saved before is saved now.
    expect(history()).toHaveLength(3);
    expect(history()[0]).toBe("kept");
  });

  it("two saves at the same time both count", async () => {
    put("VISION.md", `${FRONT}## Mission\nMine\n`);
    await manager.initialize();
    await Promise.all([manager.updateVision({ currentFocus: "Focus" }), manager.updateVision({ principles: ["Fresh"] })]);
    expect(vision()).toContain("Focus");
    expect(vision()).toContain("- Fresh");
    expect(history()).toHaveLength(2);
  });

  it("does not take a vision along to the project that was opened meanwhile", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "vision-other-"));
    put("VISION.md", `${FRONT}## Mission\nMine\n`);
    await manager.initialize();
    const save = manager.updateVision({ currentFocus: "For the first project" }).catch(() => undefined);
    manager.setProjectRoot(other);
    await save;
    expect(await manager.getVision()).toBeNull();
    expect(await manager.getVisionHistory()).toEqual([]);
    expect(fs.readdirSync(other)).toEqual([]);
    fs.rmSync(other, { recursive: true, force: true });
  });
});

describe("what forge-ui does not know in the file", () => {
  const rest = "## Notes\nKeep archive intake log\n\n- [ ] ask Ana\n";

  it("stays, byte for byte, in every other section and in the front matter", async () => {
    const before = `---\nowner: Studio records\nversion: 1.0\ncreated: 2026-12-01T00:00:00.000Z\nupdated: 2026-12-01T00:00:00.000Z\n---\n\n# Studio\n\nAn introduction.\n\n## Mission\nOld\n\n## Success Metrics\nSome words first.\n- Start: 30 seconds\n\n${rest}`;
    put("VISION.md", before);
    await manager.updateVision({ mission: "New" });
    const after = vision();
    expect(after.replace(/^version: .*$/m, "version: 1.0").replace(/^updated: .*$/m, "updated: 2026-12-01T00:00:00.000Z")).toBe(before.replace("\nOld\n", "\nNew\n"));
    expect(after).toMatch(/^version: 1\.1$/m);
  });

  it("stays below a heading of the first level, which ends the section before it", async () => {
    put("VISION.md", `${FRONT}## Mission\nOld\n\n## Success Metrics\n- a: b\n\n# Appendix\n\nLong story.\n`);
    expect((await manager.updateVision({ successMetrics: { c: "d" }, mission: "# New" })).successMetrics).toEqual({ c: "d" });
    expect(vision()).toContain("- c: d\n\n# Appendix\n\nLong story.\n");
    expect(await new VisionManager(dir).loadVision()).toMatchObject({ mission: "\\# New", successMetrics: { c: "d" } });
  });

  it("stays with Windows line endings, which are kept", async () => {
    put("VISION.md", `${FRONT}## Mission\nOld\n\n${rest}`.replaceAll("\n", "\r\n"));
    await manager.updateVision({ mission: "Two\nlines", principles: ["One"] });
    expect(vision()).toContain(rest.replaceAll("\n", "\r\n"));
    expect(vision().replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    expect(await new VisionManager(dir).loadVision()).toMatchObject({ mission: expect.stringMatching(/^Two\r?\nlines$/), principles: ["One"] });
  });

  it("stays in a file without front matter, which is read as a vision", async () => {
    put("VISION.md", `# Mine\n\n## Mission\nBake bread\n\n---\n\n${rest}`);
    expect(await manager.getVision()).toMatchObject({ mission: "Bake bread" });
    await manager.updateVision({ currentFocus: "Ovens" });
    expect(vision()).toContain(`# Mine\n\n## Mission\nBake bread\n\n---\n\n${rest}`);
    expect(await new VisionManager(dir).loadVision()).toMatchObject({ mission: "Bake bread", currentFocus: "Ovens", version: "1.1" });
  });

  it("a backslash in an old metric name still reads the same after another part was saved", async () => {
    put("VISION.md", `${FRONT}## Mission\nM\n\n## Success Metrics\n- a\\\\b: c\n`);
    const before = (await manager.getVision())!.successMetrics;
    await manager.updateVision({ strategicGoals: [{ id: "g", title: "T", description: "2. [not a goal]", priority: "high", status: "in-progress", progress: 0, metrics: [] }] as never });
    const read = (await new VisionManager(dir).loadVision())!;
    expect(read.successMetrics).toEqual(before);
    expect(read.strategicGoals).toMatchObject([{ title: "T", description: "2. [not a goal]" }]);
    // What the file has no place for is kept while forge-ui runs.
    expect((await manager.updateVision({ currentFocus: "F" })).strategicGoals[0].status).toBe("in-progress");
  });

  it("every section reads back as it was saved, whichever was there before", async () => {
    put("VISION.md", `${FRONT}## Mission\nFirst\n\n## Current Focus\nF\n\n## Mission\nThis one counts\n`);
    const update = { mission: "M", principles: ["a", "b"], currentFocus: "New focus", successMetrics: { "x:y": "fast" } };
    await manager.updateVision(update);
    expect(await new VisionManager(dir).loadVision()).toMatchObject(update);
    expect(vision()).toContain("First");
  });
});

describe("our old sample", () => {
  const sample = async () => {
    const texts = await vi.importActual<typeof import("../sample-texts")>("../sample-texts");
    const body = texts.SAMPLE_VISIONS[0];
    return `${FRONT}${body}\n`;
  };

  it("is the person's once they added a line to its front matter", async () => {
    put("VISION.md", (await sample()).replace("---\n", "---\nowner: Studio records\n"));
    await manager.getVision();
    expect(manager.getVisionForClient()!.isSample).toBe(false);
    await manager.updateVision({ mission: "Publish the catalog" });
    expect(vision()).toContain("owner: Studio records");
    expect(vision()).toContain("Build AI Agent Ecosystem");
  });

  it.each([[{}], [{ mission: "  " }], [{ principles: [], successMetrics: {} }]])("is not replaced by an empty save: %j", async (update) => {
    put("VISION.md", await sample());
    await expect(manager.updateVision(update)).rejects.toThrow("Invalid vision data");
    expect(vision()).toBe(await sample());
    expect(fs.existsSync(file("vision-events.json"))).toBe(false);
  });

  it("an empty save writes no first vision either, and leaves one that is there as it is", async () => {
    await expect(manager.updateVision({ mission: "" })).rejects.toThrow("Invalid vision data");
    expect(fs.existsSync(file("VISION.md"))).toBe(false);
    const own = visionToMarkdown({ ...emptyVision(), mission: "Mine" });
    put("VISION.md", own);
    expect(await manager.updateVision({})).toMatchObject({ mission: "Mine" });
    expect(vision()).toBe(own);
  });
});

// NEXUS: GoPMO 1.18.7.7.23
describe("what the screen gets of a vision", () => {
  const client = async (text: string) => {
    put("VISION.md", text);
    await manager.initialize();
    return manager.getVisionForClient();
  };

  it("has the timeframe that the five steps wrote, and the version and the date of the file", async () => {
    expect(await client(`${FRONT}## Mission\nSell\n\n## Current Focus\nSuccess looks like:\n- 50 cups\nTimeframe: 2 weeks\n`)).toMatchObject({
      timeframe: "2 weeks",
      version: "1.0",
      updated: new Date("2026-12-01T00:00:00.000Z"),
      statedMetrics: ["50 cups"],
    });
  });

  it("has the metrics of both places, and takes no other line for one", async () => {
    const vision = await client("## Mission\nSell\n\n## Current Focus\n- Paint the door\nSuccess looks like:\n- 50 cups\n- Two: visits a day\nTimeframe:\nShip translations\n- Not a metric\n\n## Success Metrics\n- Returns: few\n- Cups: 50\n");
    expect([vision?.statedMetrics, vision?.timeframe]).toEqual([["Returns: few", "Cups: 50", "50 cups", "Two: visits a day"], undefined]);
  });

  it("reads a version and a date with a space before the colon", async () => {
    expect(await client("---\nversion : 8.7\nupdated : 2024-06-01T00:00:00Z\n---\n## Mission\nSell\n")).toMatchObject({ version: "8.7", updated: new Date("2024-06-01T00:00:00Z") });
  });

  it("makes up neither of them for a file that a person wrote", async () => {
    const vision = await client("## Mission\nSell\n\n## Current Focus\nThe Timeframe: open\n");
    expect([vision?.mission, vision?.timeframe, vision?.version, vision?.updated]).toEqual(["Sell", undefined, undefined, undefined]);
  });

  it("keeps a number that belongs to the text of a list item", async () => {
    expect((await client("## Principles\n- 1. Safety first\n- 2024 is over\n1. Ask\n* 3 cups\n"))?.principles).toEqual(["1. Safety first", "2024 is over", "Ask", "3 cups"]);
  });

  it.each([
    ["Be kind", "not-started", false],
    ["Enterprise Grade", "not-started", true],
    ["Be kind", "in-progress", true],
    // Its rule looks only at decisions of high impact, and the screen sends "medium".
    ["Developer Experience First", "not-started", false],
  ])("the alignment check knows whether it can compare: %s, %s", async (principle, status, checked) => {
    await client(`## Mission\nSell\n\n## Principles\n- ${principle}\n\n## Strategic Goals\n1. [Open the bar] - Priority: high\n`);
    const vision = await manager.getVision();
    vision!.strategicGoals[0].status = status as "not-started" | "in-progress";
    expect(await manager.checkAlignment({ id: "1", type: "user-check", description: "Buy cups", impact: "medium", rationale: "Buy cups" })).toMatchObject({ checked });
  });
});
