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
import { execFileSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return { ...actual, open: vi.fn(actual.open), lstat: vi.fn(actual.lstat), opendir: vi.fn(actual.opendir) };
});
const fsp = await import("fs/promises");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { ContainedPathError, ensureDirInside, listInside, readCapped, readInside, relInside, removeInside, replaceInside, writeInside } from "../contained-fs";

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

/** The flags of every open of a file. The folders on the way are opened too, with O_DIRECTORY. */
function fileOpens(): number[] {
  return vi.mocked(fsp.open).mock.calls.map((call) => Number(call[1])).filter((f) => !(f & fs.constants.O_DIRECTORY));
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

  it("refuses a folder that is swapped for a symlink after its lstat check", async () => {
    // Simulates the race: lstat reports a real folder, but the path is a symlink by the time the
    // folder is opened (or, without /proc, its real path is taken).
    fs.symlinkSync(outside, path.join(root, ".claude"));
    const realLstat = vi.mocked(fsp.lstat).getMockImplementation()!;
    vi.mocked(fsp.lstat).mockImplementation(async (p, ...rest) =>
      String(p).endsWith(`${path.sep}.claude`) ? fsp.stat(p) : realLstat(p, ...rest),
    );
    try {
      expect(["symlink-folder", "outside-project"]).toContain(await reasonOf(ensureDirInside(root, ".claude")));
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
    const flags = fileOpens();
    expect(flags).toHaveLength(2);
    for (const f of flags) expect(f & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW);
  });

  it("never truncates on open: O_TRUNC is not among the flags", async () => {
    await writeInside(root, "a.txt", "x", { maxBytes: 100 });
    for (const f of fileOpens()) expect(f & fs.constants.O_TRUNC).toBe(0);
  });

  it("refuses a symlinked file before opening it (the check that also runs where O_NOFOLLOW does not exist)", async () => {
    fs.symlinkSync(path.join(outside, "target"), path.join(root, "a.txt"));
    expect(await reasonOf(writeInside(root, "a.txt", "x", { maxBytes: 100 }))).toBe("not-a-regular-file");
    expect(await reasonOf(readInside(root, "a.txt", { maxBytes: 100 }))).toBe("not-a-regular-file");
    expect(fileOpens()).toEqual([]);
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

  it.runIf(process.platform === "linux")("a recursive remove takes a name that is not UTF-8", async () => {
    fs.mkdirSync(path.join(root, "odd"));
    fs.writeFileSync(Buffer.concat([Buffer.from(path.join(root, "odd") + "/"), Buffer.from([0x61, 0xff])]), "x");
    expect(await removeInside(root, "odd", { recursive: true })).toBe(true);
    expect(fs.existsSync(path.join(root, "odd"))).toBe(false);
  });

  it("relInside maps a path inside the root and refuses one outside", () => {
    expect(relInside(root, path.join(root, "a", "b.json"))).toBe("a/b.json");
    expect(relInside(root, "a/b.json")).toBe("a/b.json");
    expect(() => relInside(root, path.join(outside, "target"))).toThrow(ContainedPathError);
    expect(() => relInside(root, root)).toThrow(ContainedPathError);
    expect(() => relInside(root, path.join(root, "..", "x"))).toThrow(ContainedPathError);
  });
});

/**
 * Swap the project's .claude for a symlink to `outside` at the moment `when` matches a call, the way a
 * second process could between a check and its use. The real folder is left as .claude.real.
 */
function swapOn(method: "open" | "lstat", when: (target: string, flags: number) => boolean): () => boolean {
  const mock = vi.mocked(fsp[method]) as unknown as ReturnType<typeof vi.fn>;
  const real = mock.getMockImplementation()!;
  let swapped = false;
  mock.mockImplementation((target: string, ...rest: unknown[]) => {
    if (!swapped && when(String(target), Number(rest[0]))) {
      swapped = true;
      fs.renameSync(path.join(root, ".claude"), path.join(root, ".claude.real"));
      fs.symlinkSync(outside, path.join(root, ".claude"));
    }
    return real(target, ...rest);
  });
  return () => {
    mock.mockImplementation(real);
    return swapped;
  };
}

describe.runIf(process.platform === "linux")("a folder swapped for a symlink between the check and its use", () => {
  const isFileOpen = (name: string) => (target: string, flags: number) =>
    target.endsWith(`/${name}`) && !(flags & fs.constants.O_DIRECTORY);

  beforeEach(() => {
    fs.mkdirSync(path.join(root, ".claude"));
    fs.writeFileSync(path.join(root, ".claude/target"), "inside\n");
  });

  it("writes into the folder that was checked", async () => {
    const restore = swapOn("open", isFileOpen("target"));
    await writeInside(root, ".claude/target", "new", { maxBytes: 100 });
    expect(restore()).toBe(true);
    expect(fs.readFileSync(path.join(outside, "target"), "utf-8")).toBe("outside\n");
    expect(fs.readFileSync(path.join(root, ".claude.real/target"), "utf-8")).toBe("new");
  });

  it("replaces and renames in the folder that was checked", async () => {
    const restore = swapOn("open", isFileOpen("target.tmp"));
    await replaceInside(root, ".claude/target", "new", { maxBytes: 100 });
    expect(restore()).toBe(true);
    expect(fs.readdirSync(outside)).toEqual(["target"]);
    expect(fs.readFileSync(path.join(outside, "target"), "utf-8")).toBe("outside\n");
    expect(fs.readFileSync(path.join(root, ".claude.real/target"), "utf-8")).toBe("new");
  });

  it("reads from the folder that was checked", async () => {
    const restore = swapOn("open", isFileOpen("target"));
    expect(await readInside(root, ".claude/target", { maxBytes: 100 })).toBe("inside\n");
    expect(restore()).toBe(true);
  });

  it("removes from the folder that was checked", async () => {
    const restore = swapOn("lstat", (target) => target.endsWith("/target"));
    expect(await removeInside(root, ".claude/target")).toBe(true);
    expect(restore()).toBe(true);
    expect(fs.readdirSync(outside)).toEqual(["target"]);
  });

  it("does not write to or read from a folder that was moved out of the project", async () => {
    const away = path.join(outside, "moved");
    for (const run of [
      () => writeInside(root, ".claude/target", "new", { maxBytes: 100 }),
      () => readInside(root, ".claude/target", { maxBytes: 100 }),
    ]) {
      const realOpen = vi.mocked(fsp.open).getMockImplementation()!;
      vi.mocked(fsp.open).mockImplementation(async (...args) => {
        if (isFileOpen("target")(String(args[0]), Number(args[1]))) fs.renameSync(path.join(root, ".claude"), away);
        return realOpen(...args);
      });
      await expect(run()).rejects.toThrow(/moved out of the project/);
      vi.mocked(fsp.open).mockImplementation(realOpen);
      expect(fs.readFileSync(path.join(away, "target"), "utf-8")).toBe("inside\n");
      fs.renameSync(away, path.join(root, ".claude"));
    }
  });

  it("removes a folder tree through the folders it opened, not by path", async () => {
    fs.mkdirSync(path.join(root, ".claude/deep/er"), { recursive: true });
    fs.writeFileSync(path.join(root, ".claude/deep/er/a"), "x");
    const restore = swapOn("lstat", (target) => target.endsWith("/target"));
    // The folder itself is now a symlink, which is not removed as a folder.
    await expect(removeInside(root, ".claude", { recursive: true })).rejects.toThrow(/ENOTDIR/);
    expect(restore()).toBe(true);
    expect(fs.readFileSync(path.join(outside, "target"), "utf-8")).toBe("outside\n");
    expect(fs.readdirSync(path.join(root, ".claude.real"))).toEqual([]);
  });

  it("creates no folder outside", async () => {
    const restore = swapOn("lstat", (target) => target.endsWith("/forge"));
    await writeInside(root, ".claude/forge/a.md", "x", { maxBytes: 100 });
    expect(restore()).toBe(true);
    expect(fs.readdirSync(outside)).toEqual(["target"]);
  });

  it("names the real path, not the open folder, in an error", async () => {
    fs.chmodSync(path.join(root, ".claude/target"), 0o000);
    const error = await readInside(root, ".claude/target", { maxBytes: 100 }).then(() => undefined, (e: Error) => e);
    // root may read anything; then there is no error to look at.
    if (process.getuid?.() !== 0) {
      expect(error?.message).toContain(path.join(fs.realpathSync(root), ".claude/target"));
      expect(error?.message).not.toContain("/proc/self/fd");
    }
  });

  it("without /proc, refuses before anything is written or read", async () => {
    vi.resetModules();
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    try {
      const other = await import("../contained-fs");
      await other.writeInside(root, ".claude/plain", "x", { maxBytes: 100 });
      expect(fs.readFileSync(path.join(root, ".claude/plain"), "utf-8")).toBe("x");

      const restore = swapOn("open", isFileOpen("target"));
      await expect(other.writeInside(root, ".claude/target", "new", { maxBytes: 100 })).rejects.toThrow(/symlink/);
      expect(restore()).toBe(true);
      expect(fs.readFileSync(path.join(outside, "target"), "utf-8")).toBe("outside\n");
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });
});

describe("reads", () => {
  it("refuses a hard-linked file, which can be a file outside the project", async () => {
    fs.linkSync(path.join(outside, "target"), path.join(root, "a.txt"));
    expect(await reasonOf(readInside(root, "a.txt", { maxBytes: 100 }))).toBe("hard-link");
  });

  it("readCapped follows a link to a regular file and reports a missing one as ENOENT", async () => {
    fs.symlinkSync(path.join(outside, "target"), path.join(root, "link"));
    expect(await readCapped(path.join(root, "link"))).toBe("outside\n");
    await expect(readCapped(path.join(root, "missing"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("readCapped reads a file larger than one chunk whole", async () => {
    const text = "0123456789abcdef".repeat(200_000);
    fs.writeFileSync(path.join(root, "big"), text);
    expect(await readCapped(path.join(root, "big"))).toBe(text);
    expect(await reasonOf(readCapped(path.join(root, "big"), { maxBytes: text.length - 1 }))).toBe("too-large");
  });

  it.runIf(process.platform === "linux")("readCapped refuses a device and a pipe instead of waiting on them", async () => {
    fs.symlinkSync("/dev/zero", path.join(root, "zero"));
    execFileSync("mkfifo", [path.join(root, "pipe")]);
    expect(await reasonOf(readCapped(path.join(root, "zero")))).toBe("not-a-regular-file");
    expect(await reasonOf(readCapped(path.join(root, "pipe")))).toBe("not-a-regular-file");
  });

  it.runIf(process.platform === "linux")("stops at the cap for a file that reports no size", async () => {
    expect(fs.statSync("/proc/cpuinfo").size).toBe(0);
    expect(await reasonOf(readCapped("/proc/cpuinfo", { maxBytes: 10 }))).toBe("too-large");
  });

  it.runIf(process.platform === "linux")("does not read such a file byte by byte", async () => {
    const realOpen = vi.mocked(fsp.open).getMockImplementation()!;
    let reads = 0;
    vi.mocked(fsp.open).mockImplementationOnce(async (...args) => {
      const handle = await realOpen(...args);
      const read = handle.read.bind(handle) as (...a: unknown[]) => unknown;
      handle.read = ((...a: unknown[]) => (reads++, read(...a))) as typeof handle.read;
      return handle;
    });
    const text = await readCapped("/proc/self/environ");
    expect(text).toBe(fs.readFileSync("/proc/self/environ", "utf-8"));
    expect(text.length).toBeGreaterThan(100);
    expect(reads).toBeLessThan(text.length / 10);
  });
});

describe("listInside", () => {
  it("gives the names up to the cap, and null for a folder that is not there", async () => {
    expect(await listInside(root, "notes", { max: 9 })).toBeNull();
    fs.mkdirSync(path.join(root, "notes"));
    for (const name of ["a", "b", "c"]) fs.writeFileSync(path.join(root, "notes", name), "");
    expect((await listInside(root, "notes", { max: 9 }))?.sort()).toEqual(["a", "b", "c"]);
    expect(await listInside(root, "notes", { max: 2 })).toHaveLength(2);
  });

  it("refuses a folder that is a link, and one swapped for a link after its check", async () => {
    fs.writeFileSync(path.join(outside, "private.txt"), "");
    fs.symlinkSync(outside, path.join(root, "link"));
    expect(await reasonOf(listInside(root, "link", { max: 9 }))).toBe("symlink-folder");

    fs.mkdirSync(path.join(root, "notes"));
    const realOpendir = vi.mocked(fsp.opendir).getMockImplementation()!;
    vi.mocked(fsp.opendir).mockImplementationOnce(async (...args) => {
      fs.renameSync(path.join(root, "notes"), path.join(root, "moved"));
      fs.symlinkSync(outside, path.join(root, "notes"));
      return realOpendir(...args);
    });
    expect(await reasonOf(listInside(root, "notes", { max: 9 }))).toBe("outside-project");
    // On Linux the names came through the open folder, never through the path that is a link now.
    if (process.platform === "linux") expect(vi.mocked(fsp.opendir).mock.lastCall?.[0]).toMatch(/^\/proc\/self\/fd\/\d+$/);
  });
});
