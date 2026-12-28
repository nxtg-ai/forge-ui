// @vitest-environment node
/**
 * The decisions of a project: saved, listed, settled once, and never outside the project.
 * NEXUS: GoPMO 1.18.7.7.24.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

const logged = vi.hoisted(() => vi.fn());
vi.mock("../../utils/logger", () => ({ getLogger: () => ({ info: logged, warn: logged, error: logged, debug: logged }) }));
import { DECISIONS_DIR, listDecisions, MAX_DECISIONS, proposalSchema, saveProposal, settleDecision } from "../decision-store";

let base: string;
let root: string;
const at = (name: string) => path.join(root, DECISIONS_DIR, name);
const proposal = (title: string) => proposalSchema.parse({ title, description: "Why", approach: "How", rationale: "Because", tradeoffs: ["Slower"], impact: "critical" });
const put = async (name: string, content: unknown) => {
  await fs.mkdir(path.join(root, DECISIONS_DIR), { recursive: true });
  await fs.writeFile(at(name), typeof content === "string" ? content : JSON.stringify(content));
};

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(tmpdir(), "decision-store-"));
  root = path.join(base, "shop");
  await fs.mkdir(root);
});
afterEach(() => fs.rm(base, { recursive: true, force: true }));

describe("saving", () => {
  it("looking writes nothing", async () => {
    expect(await listDecisions(root)).toEqual({ decisions: [], unreadable: [], notShown: 0 });
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("keeps a proposal, an approval and a rejection as one file each", async () => {
    const [a, b, c] = [await saveProposal(root, proposal("A")), await saveProposal(root, proposal("B")), await saveProposal(root, proposal("C"))];
    await settleDecision(root, a.id, "approved");
    await settleDecision(root, b.id, "rejected");
    const { decisions, unreadable } = await listDecisions(root);
    expect(unreadable).toEqual([]);
    expect(Object.fromEntries(decisions.map((d) => [d.title, d.status]))).toEqual({ A: "approved", B: "rejected", C: "proposed" });
    expect(decisions.find((d) => d.id === a.id)).toMatchObject({ approach: "How", tradeoffs: ["Slower"], impact: "critical", decidedAt: expect.any(String) });
    expect((await fs.readdir(path.join(root, DECISIONS_DIR))).sort()).toEqual([a, b, c].map((d) => `${d.id}.json`).sort());
    // Nobody is named: forge-ui does not know who decided.
    expect(await fs.readFile(at(`${a.id}.json`), "utf-8")).not.toMatch(/proposedBy|approvedBy/);
  });

  it("settles a decision once", async () => {
    const { id } = await saveProposal(root, proposal("A"));
    await settleDecision(root, id, "approved");
    const before = await fs.readFile(at(`${id}.json`), "utf-8");
    await expect(settleDecision(root, id, "rejected")).rejects.toMatchObject({ status: 409, message: expect.stringContaining("approved already") });
    expect(await fs.readFile(at(`${id}.json`), "utf-8")).toBe(before);
  });

  it("keeps what somebody else wrote into the file", async () => {
    await put("by-hand.json", { title: "By hand", status: "discussing", proposedAt: "2026-12-01T10:00:00Z", ticket: "SHOP-7", proposedBy: "Kim" });
    expect(await settleDecision(root, "by-hand", "approved")).toMatchObject({ proposedBy: "Kim", status: "approved" });
    expect(JSON.parse(await fs.readFile(at("by-hand.json"), "utf-8"))).toMatchObject({ ticket: "SHOP-7", proposedBy: "Kim", status: "approved" });
  });
});

describe("files from somebody else", () => {
  it("writes nothing of a file into the log", async () => {
    await put("draft.json", "Quarterly draft");
    await put("wrong.json", { title: "Quarterly draft", status: "Quarterly draft", proposedAt: "x" });
    expect((await listDecisions(root)).unreadable).toHaveLength(2);
    expect(logged).toHaveBeenCalled();
    expect(JSON.stringify(logged.mock.calls)).not.toContain("Quarterly");
  });

  it("can settle a long file without line breaks", async () => {
    const many = Array.from({ length: 70_000 }, () => 1);
    await put("long.json", { title: "Long", status: "proposed", proposedAt: "2026-12-01T10:00:00Z", many });
    await settleDecision(root, "long", "rejected");
    expect((await listDecisions(root)).decisions[0]).toMatchObject({ id: "long", status: "rejected" });
    expect(JSON.parse(await fs.readFile(at("long.json"), "utf-8")).many).toHaveLength(70_000);
  });

  it("names what it cannot read and shows the rest", async () => {
    await put("conflict.json", "<<<<<<< HEAD\n{}");
    await put("no-title.json", { status: "proposed", proposedAt: "2026-12-01T10:00:00Z" });
    await put("bad name!.json", {});
    await put("huge.json", { title: "x", status: "proposed", proposedAt: "2026-12-01T10:00:00Z", pad: "x".repeat(300 * 1024) });
    await put("notes.txt", "not a decision");
    const { id } = await saveProposal(root, proposal("Good"));
    const { decisions, unreadable } = await listDecisions(root);
    expect(decisions.map((d) => d.id)).toEqual([id]);
    expect(unreadable.sort()).toEqual(["bad name!.json", "conflict.json", "huge.json", "no-title.json"]);
  });

  it("takes the id from the file name, not from the file", async () => {
    await put("real.json", { id: "../../other", title: "T", status: "proposed", proposedAt: "2026-12-01T10:00:00Z" });
    expect((await listDecisions(root)).decisions[0].id).toBe("real");
  });

  it("does not read or change a file outside the project", async () => {
    const secret = { title: "Outside", status: "proposed", proposedAt: "2026-12-01T10:00:00Z" };
    await fs.writeFile(path.join(base, "outside.json"), JSON.stringify(secret));
    await put("keep.json", secret);
    await fs.symlink(path.join(base, "outside.json"), at("link.json"));
    await fs.link(path.join(base, "outside.json"), at("hard.json"));
    const { decisions, unreadable } = await listDecisions(root);
    expect(decisions.map((d) => d.id)).toEqual(["keep"]);
    expect(unreadable.sort()).toEqual(["hard.json", "link.json"]);
    for (const id of ["link", "hard"]) await expect(settleDecision(root, id, "approved")).rejects.toThrow();
    for (const id of ["../../../outside", "..", "a/b", ""]) await expect(settleDecision(root, id, "approved")).rejects.toMatchObject({ status: 404 });
    expect(JSON.parse(await fs.readFile(path.join(base, "outside.json"), "utf-8"))).toEqual(secret);
  });

  it("does not follow a folder that is a link", async () => {
    await fs.mkdir(path.join(base, "elsewhere"));
    await fs.mkdir(path.join(root, ".claude"));
    await fs.symlink(path.join(base, "elsewhere"), path.join(root, DECISIONS_DIR));
    await expect(saveProposal(root, proposal("A"))).rejects.toThrow();
    await expect(listDecisions(root)).rejects.toThrow();
    expect(await fs.readdir(path.join(base, "elsewhere"))).toEqual([]);
  });

  it("does not make a project folder that is gone", async () => {
    await fs.rm(root, { recursive: true });
    await expect(saveProposal(root, proposal("A"))).rejects.toThrow("not there any more");
    expect(await fs.readdir(base)).toEqual([]);
  });

  it("shows a new proposal also when there are very many, and says how many it leaves out", async () => {
    await Promise.all(Array.from({ length: MAX_DECISIONS + 3 }, (_, i) => put(`d-${String(i).padStart(4, "0")}.json`, { title: `${i}`, status: "proposed", proposedAt: "2026-12-01T10:00:00Z" })));
    const { id } = await saveProposal(root, proposal("New"));
    const { decisions, notShown } = await listDecisions(root);
    expect(decisions).toHaveLength(MAX_DECISIONS);
    expect(decisions[0].id).toBe(id);
    expect(notShown).toBe(4);
  });
});
