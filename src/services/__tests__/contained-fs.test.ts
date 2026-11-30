// @vitest-environment node
/**
 * contained-fs.ts: each guard on its own (GHSA-c6cm-5wpm-gx44).
 *
 * Several guards overlap on Linux: a symlinked folder is refused by its own check and also by the
 * "not a folder" check, and a symlinked file is refused by the lstat check and also by O_NOFOLLOW.
 * The overlap is deliberate (O_NOFOLLOW does not exist on Windows), so each guard is pinned here by
 * the reason it reports or by the call it makes.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03 (forge-pm seat: guards with no test that fails without them).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return { ...actual, open: vi.fn(actual.open), lstat: vi.fn(actual.lstat) };
});
const fsp = await import("fs/promises");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { ContainedPathError, ensureDirInside, readInside, relInside, removeInside, replaceInside, writeInside } from "../contained-fs";

let root: string;
let outside: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "contained-root-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "contained-out-"));
  fs.writeFileSync(path.join(outside, "target"), "outside\n");
  vi.mocked(fsp.open).mockClear();
  vi.mocked(fsp.lstat).mockClear();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ContainedPathError);
  return (error as ContainedPathError).reason;
}

describe("folders on the way to the file", () => {
  it("names a symlinked folder as a symlink", async () => {
    fs.symlinkSync(outside, path.join(root, ".claude"));
    expect(await reasonOf(writeInside(root, ".claude/x.json", "{}", { maxBytes: 100 }))).toBe("symlink-folder");
    expect(fs.readdirSync(outside)).toEqual(["target"]);
  });

  it("names a file where a folder belongs as not a folder", async () => {
    fs.writeFileSync(path.join(root, ".claude"), "file");
    expect(await reasonOf(ensureDirInside(root, ".claude/forge"))).toBe("not-a-folder");
  });

  it("creates missing folders one level at a time", async () => {
    await writeInside(root, ".claude/forge/agents/a.md", "x", { maxBytes: 100 });
    expect(fs.readFileSync(path.join(root, ".claude/forge/agents/a.md"), "utf-8")).toBe("x");
  });

  it("refuses a folder that is swapped for a symlink after its lstat check (the real-path backstop)", async () => {
    // Simulates the race: lstat reports a real folder, but the path is a symlink by the time the
    // real path is taken.
    fs.symlinkSync(outside, path.join(root, ".claude"));
    const realLstat = vi.mocked(fsp.lstat).getMockImplementation()!;
    vi.mocked(fsp.lstat).mockImplementation(async (p, ...rest) =>
      String(p).endsWith(`${path.sep}.claude`) ? fsp.stat(p) : realLstat(p, ...rest),
    );
    try {
      expect(await reasonOf(ensureDirInside(root, ".claude"))).toBe("outside-project");
    } finally {
      vi.mocked(fsp.lstat).mockImplementation(realLstat);
    }
  });

  it("refuses a path that leaves the project", async () => {
    expect(await reasonOf(writeInside(root, "../escape.txt", "x", { maxBytes: 100 }))).toBe("outside-project");
    expect(await reasonOf(writeInside(root, "/etc/passwd", "x", { maxBytes: 100 }))).toBe("outside-project");
  });

  it("reads nothing, and creates nothing, when a folder is missing", async () => {
    expect(await readInside(root, ".claude/missing.json", { maxBytes: 100 })).toBeNull();
    expect(fs.existsSync(path.join(root, ".claude"))).toBe(false);
  });
});

describe("the file itself", () => {
  it("opens with O_NOFOLLOW for writes and reads", async () => {
    await writeInside(root, "a.txt", "x", { maxBytes: 100 });
    await readInside(root, "a.txt", { maxBytes: 100 });
    const flags = vi.mocked(fsp.open).mock.calls.map((call) => Number(call[1]));
    expect(flags).toHaveLength(2);
    for (const f of flags) expect(f & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW);
  });

  it("never truncates on open: O_TRUNC is not among the flags", async () => {
    await writeInside(root, "a.txt", "x", { maxBytes: 100 });
    expect(Number(vi.mocked(fsp.open).mock.calls[0][1]) & fs.constants.O_TRUNC).toBe(0);
  });

  it("refuses a symlinked file before opening it (the check that also runs where O_NOFOLLOW does not exist)", async () => {
    fs.symlinkSync(path.join(outside, "target"), path.join(root, "a.txt"));
    expect(await reasonOf(writeInside(root, "a.txt", "x", { maxBytes: 100 }))).toBe("not-a-regular-file");
    expect(await reasonOf(readInside(root, "a.txt", { maxBytes: 100 }))).toBe("not-a-regular-file");
    expect(vi.mocked(fsp.open)).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(outside, "target"), "utf-8")).toBe("outside\n");
  });

  it("refuses a hard-linked file and leaves it unchanged", async () => {
    fs.linkSync(path.join(outside, "target"), path.join(root, "a.txt"));
    expect(await reasonOf(writeInside(root, "a.txt", "x", { maxBytes: 100 }))).toBe("hard-link");
    expect(fs.readFileSync(path.join(outside, "target"), "utf-8")).toBe("outside\n");
  });

  it("reports a folder at the file's path as EISDIR, like the write itself would", async () => {
    fs.mkdirSync(path.join(root, "a.txt"));
    await expect(writeInside(root, "a.txt", "x", { maxBytes: 100 })).rejects.toMatchObject({ code: "EISDIR" });
  });

  it("replaces, creates exclusively, and appends", async () => {
    await writeInside(root, "a.txt", "first-long", { maxBytes: 100 });
    await writeInside(root, "a.txt", "second", { maxBytes: 100 });
    expect(fs.readFileSync(path.join(root, "a.txt"), "utf-8")).toBe("second");
    await expect(writeInside(root, "a.txt", "x", { mode: "create", maxBytes: 100 })).rejects.toMatchObject({ code: "EEXIST" });
    await writeInside(root, "a.txt", "+more", { mode: "append", maxBytes: 100 });
    expect(fs.readFileSync(path.join(root, "a.txt"), "utf-8")).toBe("second+more");
  });
});

describe("replaceInside", () => {
  it("replaces the file through a temp file and leaves no temp behind", async () => {
    fs.writeFileSync(path.join(root, "s.json"), "old");
    await replaceInside(root, "s.json", "new", { maxBytes: 100 });
    expect(fs.readFileSync(path.join(root, "s.json"), "utf-8")).toBe("new");
    expect(fs.existsSync(path.join(root, "s.json.tmp"))).toBe(false);
  });

  it("removes a planted temp symlink instead of writing through it", async () => {
    fs.symlinkSync(path.join(outside, "target"), path.join(root, "s.json.tmp"));
    await replaceInside(root, "s.json", "new", { maxBytes: 100 });
    expect(fs.readFileSync(path.join(outside, "target"), "utf-8")).toBe("outside\n");
    expect(fs.lstatSync(path.join(root, "s.json")).isFile()).toBe(true);
  });

  it("runs concurrent replaces of one file one after another, so none fails on the shared temp file", async () => {
    // Two state saves in the same tick used to collide on <name>.tmp (EEXIST) and stop the server.
    const writes = Array.from({ length: 8 }, (_, i) => replaceInside(root, "s.json", `v${i}`, { maxBytes: 100 }));
    await expect(Promise.all(writes)).resolves.toHaveLength(8);
    expect(fs.readFileSync(path.join(root, "s.json"), "utf-8")).toBe("v7");
    expect(fs.existsSync(path.join(root, "s.json.tmp"))).toBe(false);
  });

  it("refuses to replace a symlinked or hardlinked file, like writeInside", async () => {
    fs.symlinkSync(path.join(outside, "target"), path.join(root, "s.json"));
    expect(await reasonOf(replaceInside(root, "s.json", "x", { maxBytes: 100 }))).toBe("not-a-regular-file");
    fs.rmSync(path.join(root, "s.json"));
    fs.linkSync(path.join(outside, "target"), path.join(root, "s.json"));
    expect(await reasonOf(replaceInside(root, "s.json", "x", { maxBytes: 100 }))).toBe("hard-link");
  });
});

describe("size caps", () => {
  it("refuses a write over the cap before opening the file", async () => {
    expect(await reasonOf(writeInside(root, "a.txt", "x".repeat(101), { maxBytes: 100 }))).toBe("too-large");
    expect(vi.mocked(fsp.open)).not.toHaveBeenCalled();
  });

  it("refuses an append that would grow the file past the cap", async () => {
    await writeInside(root, "a.txt", "x".repeat(90), { maxBytes: 100 });
    expect(await reasonOf(writeInside(root, "a.txt", "y".repeat(20), { mode: "append", maxBytes: 100 }))).toBe("too-large");
    expect(fs.readFileSync(path.join(root, "a.txt"), "utf-8")).toBe("x".repeat(90));
  });

  it("refuses to read a file over the cap", async () => {
    fs.writeFileSync(path.join(root, "a.txt"), "x".repeat(101));
    expect(await reasonOf(readInside(root, "a.txt", { maxBytes: 100 }))).toBe("too-large");
  });
});

describe("removeInside and relInside (round 4)", () => {
  it("removes a symlink itself and leaves its target", async () => {
    fs.symlinkSync(path.join(outside, "target"), path.join(root, "link"));
    expect(await removeInside(root, "link")).toBe(true);
    expect(fs.existsSync(path.join(root, "link"))).toBe(false);
    expect(fs.readFileSync(path.join(outside, "target"), "utf-8")).toBe("outside\n");
  });

  it("deletes nothing through a symlinked folder", async () => {
    fs.symlinkSync(outside, path.join(root, ".claude"));
    expect(await reasonOf(removeInside(root, ".claude/target"))).toBe("symlink-folder");
    expect(fs.readdirSync(outside)).toEqual(["target"]);
  });

  it("removes a real folder only with recursive, and returns false when it is missing", async () => {
    fs.mkdirSync(path.join(root, "d"));
    fs.writeFileSync(path.join(root, "d", "f"), "x");
    await expect(removeInside(root, "d")).rejects.toMatchObject({ code: "EISDIR" });
    expect(await removeInside(root, "d", { recursive: true })).toBe(true);
    expect(fs.existsSync(path.join(root, "d"))).toBe(false);
    expect(await removeInside(root, "d/missing")).toBe(false);
  });

  it("a recursive remove does not follow a symlink inside the folder", async () => {
    fs.mkdirSync(path.join(root, "d"));
    fs.symlinkSync(outside, path.join(root, "d", "out"));
    await removeInside(root, "d", { recursive: true });
    expect(fs.readdirSync(outside)).toEqual(["target"]);
  });

  it("relInside maps a path inside the root and refuses one outside", () => {
    expect(relInside(root, path.join(root, "a", "b.json"))).toBe("a/b.json");
    expect(relInside(root, "a/b.json")).toBe("a/b.json");
    expect(() => relInside(root, path.join(outside, "target"))).toThrow(ContainedPathError);
    expect(() => relInside(root, root)).toThrow(ContainedPathError);
    expect(() => relInside(root, path.join(root, "..", "x"))).toThrow(ContainedPathError);
  });
});
