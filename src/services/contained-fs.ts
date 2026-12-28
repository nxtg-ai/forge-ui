/**
 * Reads and writes that stay inside a project folder.
 *
 * A project can come from someone else (a cloned repository), so any file or folder under it may be
 * a symlink or a hard link to something outside it. Every init and vision write goes through
 * writeInside(), and every read of those files through readInside():
 *
 * - Each folder from the project root down to the file is checked with lstat and refused if it is
 *   a symlink or not a folder. Missing folders are created one at a time, never with a recursive
 *   mkdir that would follow a symlink. The parent's real path must be inside the project's.
 * - On Linux each checked folder is held open, and the next step goes through that open folder
 *   (/proc/self/fd), so a folder swapped for a symlink after its check is not followed. A folder
 *   tree is removed the same way, one held folder at a time.
 * - The file is opened with O_NOFOLLOW and without O_TRUNC. It must be a regular file with one
 *   link before anything is written or read. Only then is it truncated.
 * - Every write and read has a byte cap. A read stops at the cap, whatever size the file reports.
 *
 * Node has no openat(), so without /proc (macOS, Windows) the window is made smaller, not closed: the
 * opened file is compared with the file at the re-checked path before anything is written or read.
 * A process that swaps folders at the right moments can still win there: an empty file can appear
 * outside the project before the comparison refuses it, and creating a folder, a rename and a
 * removal are not compared.
 * O_NOFOLLOW is 0 where the platform has none (Windows); the lstat checks still run there.
 *
 * NEXUS: GHSA-c6cm-5wpm-gx44, DIRECTIVE-NXTG-20261130-03.
 */

import { randomBytes } from "node:crypto";
import * as fs from "fs/promises";
import * as path from "path";

// fs/promises, not "fs": the unit-test setup mocks "fs" (src/test/setup.ts).
const { constants } = fs;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
// A FIFO must not block the open; the file type is checked right after it.
const NONBLOCK = constants.O_NONBLOCK ?? 0;
const DIRECTORY = constants.O_DIRECTORY ?? 0;
type FileHandle = fs.FileHandle;

/** Refused because of what is on disk: a symlink, a hard link, a folder outside the project. */
export class ContainedPathError extends Error {
  constructor(
    readonly relPath: string,
    readonly reason: "symlink-folder" | "not-a-folder" | "outside-project" | "not-a-regular-file" | "hard-link" | "too-large",
    message: string,
  ) {
    super(message);
    this.name = "ContainedPathError";
  }

  /** True when the problem is the file itself rather than a folder on the way to it. */
  get isFileProblem(): boolean {
    return this.reason === "not-a-regular-file" || this.reason === "hard-link";
  }

  /**
   * True for a refusal to follow a link or leave the project. False for plain
   * bad state (a file where a folder should be, a size over the cap), which
   * callers report like any other failed write.
   */
  get isRefusal(): boolean {
    return this.reason !== "not-a-folder" && this.reason !== "too-large";
  }
}

function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** The path's parts, refusing absolute paths and "..". */
function relParts(relPath: string): string[] {
  const parts = path.normalize(relPath).split(/[\\/]+/).filter((part) => part !== "" && part !== ".");
  if (path.isAbsolute(relPath) || parts.includes("..")) {
    throw new ContainedPathError(relPath, "outside-project", `${relPath} is not a path inside the project.`);
  }
  return parts;
}

/** A checked folder inside the project, valid while the callback it is passed to runs. */
interface HeldDir {
  /** Put before "/name" to reach an entry: the open folder on Linux, else the real path. */
  base: string;
  /** The folder's real path. */
  real: string;
  /** Refuse unless the folder is still in the project and, without an open folder, the opened file is the one at the re-checked path. */
  confirm(handle: FileHandle, name: string, relPath: string): Promise<void>;
}

let procFd: Promise<boolean> | undefined;
/** Whether /proc/self/fd/<n>/name reaches an entry of an open folder. */
function hasProcFd(): Promise<boolean> {
  procFd ??=
    process.platform === "linux"
      ? fs.stat("/proc/self/fd").then((stat) => stat.isDirectory(), () => false)
      : Promise.resolve(false);
  return procFd;
}

function symlinkFolder(walked: string): ContainedPathError {
  return new ContainedPathError(walked, "symlink-folder", `${walked} is a symlink. forge-ui writes only into real folders inside the project.`);
}

/** Check that `entry` is a real folder, creating it when asked. False when it is missing and create is false. */
async function checkFolder(entry: string, walked: string, create: boolean): Promise<boolean> {
  let stat;
  try {
    stat = await fs.lstat(entry);
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
    if (!create) return false;
    try {
      await fs.mkdir(entry);
    } catch (mkdirError) {
      if (errnoCode(mkdirError) !== "EEXIST") throw mkdirError;
    }
    stat = await fs.lstat(entry);
  }
  if (stat.isSymbolicLink()) throw symlinkFolder(walked);
  if (!stat.isDirectory()) {
    throw new ContainedPathError(walked, "not-a-folder", `${walked} is not a folder (ENOTDIR).`);
  }
  return true;
}

/** An error raised through an open folder names it as /proc/self/fd/<n>; name the real path instead. */
function withRealPath(error: unknown, base: string, real: string): unknown {
  if (base === real || !(error instanceof Error)) return error;
  const e = error as NodeJS.ErrnoException & { dest?: string };
  e.message = e.message.replaceAll(base, real);
  if (e.path) e.path = e.path.replaceAll(base, real);
  if (e.dest) e.dest = e.dest.replaceAll(base, real);
  return e;
}

/**
 * Walk from the project root to relDir, creating missing folders one level at a time, and run `use`
 * with the folder it ends in. Returns null, without calling it, when create is false and a folder
 * is missing.
 */
async function withDirInside<T>(
  root: string,
  relDir: string,
  create: boolean,
  use: (dir: HeldDir) => Promise<T>,
): Promise<T | null> {
  let rootReal: string;
  try {
    rootReal = await fs.realpath(root);
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
    if (!create) return null;
    // The project folder itself is never made: a project that was moved away would come back empty.
    throw Object.assign(new Error(`The project folder is not there any more: ${root}`), { code: "ENOENT" });
  }
  const parts = relParts(relDir);
  const real = path.join(rootReal, ...parts);
  const walkedTo = (count: number) => parts.slice(0, count).join("/");

  if (!(await hasProcFd())) {
    const walk = async (mayCreate: boolean): Promise<boolean> => {
      for (let i = 1; i <= parts.length; i++) {
        if (!(await checkFolder(path.join(rootReal, ...parts.slice(0, i)), walkedTo(i), mayCreate))) return false;
      }
      if (!isInside(rootReal, await fs.realpath(real))) {
        throw new ContainedPathError(relDir, "outside-project", `${relDir} resolves outside the project.`);
      }
      return true;
    };
    if (!(await walk(create))) return null;
    return use({
      base: real,
      real,
      async confirm(handle, name, relPath) {
        const opened = await handle.stat({ bigint: true });
        if (!(await walk(false))) throw notRegular(relPath);
        const there = await fs.lstat(path.join(real, name), { bigint: true });
        if (there.dev !== opened.dev || there.ino !== opened.ino) {
          throw new ContainedPathError(relPath, "outside-project", `${relPath} changed while it was being opened.`);
        }
      },
    });
  }

  const flags = constants.O_RDONLY | DIRECTORY | NOFOLLOW;
  let held = await fs.open(rootReal, flags);
  let base = `/proc/self/fd/${held.fd}`;
  let at = rootReal;
  try {
    for (let i = 1; i <= parts.length; i++) {
      const entry = `${base}/${parts[i - 1]}`;
      if (!(await checkFolder(entry, walkedTo(i), create))) return null;
      let next: FileHandle;
      try {
        next = await fs.open(entry, flags);
      } catch (error) {
        // Swapped for a symlink or a file since the check above.
        const code = errnoCode(error);
        if (code === "ELOOP" || code === "ENOTDIR") throw symlinkFolder(walkedTo(i));
        throw error;
      }
      await held.close();
      held = next;
      base = `/proc/self/fd/${held.fd}`;
      at = path.join(at, parts[i - 1]);
    }
    const folder = base;
    return await use({
      base,
      real,
      async confirm(_handle, _name, relPath) {
        // The open folder is followed when it is moved; one moved out of the project is not written to.
        if (!isInside(rootReal, await fs.readlink(folder))) {
          throw new ContainedPathError(relPath, "outside-project", `The folder of ${relPath} was moved out of the project.`);
        }
      },
    });
  } catch (error) {
    throw withRealPath(error, base, at);
  } finally {
    await held.close();
  }
}

/**
 * Walk from the project root to relDir, creating missing folders one level at a time. Returns the
 * absolute folder path, or null when create is false and a folder is missing.
 */
export async function ensureDirInside(root: string, relDir: string, { create = true } = {}): Promise<string | null> {
  return withDirInside(root, relDir, create, async (dir) => dir.real);
}

/**
 * The names in a folder of the project, at most `max` of them in no order, or null when the folder is
 * missing. They are read through the folder that was checked: one swapped for a link is not followed.
 */
export async function listInside(root: string, relDir: string, { max }: { max: number }): Promise<string[] | null> {
  return withDirInside(root, relDir, false, async (dir) => {
    const names: string[] = [];
    for await (const entry of await fs.opendir(dir.base)) {
      if (names.length === max) break;
      names.push(entry.name);
    }
    // Without /proc the folder is reached by its path, so look again whether it is still the same one.
    if ((await fs.realpath(dir.base)) !== dir.real) {
      throw new ContainedPathError(relDir, "outside-project", `${relDir} changed while it was being read.`);
    }
    return names;
  });
}

function notRegular(relPath: string): ContainedPathError {
  return new ContainedPathError(
    relPath,
    "not-a-regular-file",
    `${relPath} is not a regular file (it is a symlink, a folder or similar). forge-ui writes only to a regular ${relPath} in the project folder.`,
  );
}

function hardLinked(relPath: string): ContainedPathError {
  return new ContainedPathError(relPath, "hard-link", `${relPath} has more than one hard link, so it is also another file, which may be outside the project.`);
}

function tooLarge(relPath: string, maxBytes: number): ContainedPathError {
  return new ContainedPathError(relPath, "too-large", `${relPath} is over the ${maxBytes}-byte limit.`);
}

/** Read an open file, stopping at the cap whatever size it reports. */
async function readUpTo(handle: FileHandle, relPath: string, size: number, maxBytes: number): Promise<Buffer> {
  if (size > maxBytes) throw tooLarge(relPath, maxBytes);
  // One byte more than expected, so the usual file needs one read and one that returns nothing. The
  // size may be wrong or 0, so a buffer is never tiny, and it is filled before the next one is made.
  const nextBuffer = () => Buffer.allocUnsafe(Math.min(Math.max(size - total + 1, 64 * 1024), 1024 * 1024));
  const full: Buffer[] = [];
  let total = 0;
  let buffer = nextBuffer();
  let used = 0;
  for (;;) {
    const { bytesRead } = await handle.read(buffer, used, Math.min(buffer.length - used, maxBytes - total + 1), null);
    if (bytesRead === 0) return Buffer.concat([...full, buffer.subarray(0, used)], total);
    total += bytesRead;
    used += bytesRead;
    if (total > maxBytes) throw tooLarge(relPath, maxBytes);
    if (used === buffer.length) {
      full.push(buffer);
      buffer = nextBuffer();
      used = 0;
    }
  }
}

async function assertRegularOrMissing(filePath: string, relPath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(filePath);
    if (stat.isDirectory()) {
      // A folder is ordinary bad state, not a link to follow: fail like the write itself would.
      throw Object.assign(new Error(`EISDIR: ${relPath} is a folder`), { code: "EISDIR" });
    }
    if (!stat.isFile()) throw notRegular(relPath);
    return true;
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return false;
    throw error;
  }
}

export type WriteMode = "replace" | "create" | "append";

/**
 * Write a project file. "replace" creates or overwrites, "create" fails with EEXIST if the file
 * exists, and "append" adds to the end. For "append", maxBytes caps the file's size after the write.
 */
export async function writeInside(
  root: string,
  relPath: string,
  data: string,
  { mode = "replace", maxBytes }: { mode?: WriteMode; maxBytes: number },
): Promise<void> {
  const bytes = Buffer.byteLength(data, "utf-8");
  if (bytes > maxBytes) {
    throw new ContainedPathError(relPath, "too-large", `${relPath} would be ${bytes} bytes, over the ${maxBytes}-byte limit.`);
  }
  const { relDir, name } = splitFile(relPath);
  await withDirInside(root, relDir, true, (dir) => writeIn(dir, name, relPath, data, mode, maxBytes));
}

function splitFile(relPath: string): { relDir: string; name: string } {
  const parts = relParts(relPath);
  const name = parts.pop();
  if (!name) throw new ContainedPathError(relPath, "not-a-regular-file", `${relPath} names no file.`);
  return { relDir: parts.join("/"), name };
}

async function writeIn(dir: HeldDir, name: string, relPath: string, data: string, mode: WriteMode, maxBytes: number): Promise<void> {
  const filePath = `${dir.base}/${name}`;
  await assertRegularOrMissing(filePath, relPath);
  const flags =
    constants.O_WRONLY |
    constants.O_CREAT |
    NOFOLLOW |
    NONBLOCK |
    (mode === "create" ? constants.O_EXCL : 0) |
    (mode === "append" ? constants.O_APPEND : 0);
  let handle;
  try {
    handle = await fs.open(filePath, flags, 0o644);
  } catch (error) {
    if (errnoCode(error) === "ELOOP" || errnoCode(error) === "ENXIO") throw notRegular(relPath);
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw notRegular(relPath);
    if (stat.nlink > 1) throw hardLinked(relPath);
    if (mode === "append" && stat.size + Buffer.byteLength(data, "utf-8") > maxBytes) {
      throw new ContainedPathError(relPath, "too-large", `${relPath} would grow past the ${maxBytes}-byte limit.`);
    }
    await dir.confirm(handle, name, relPath);
    if (mode === "replace") await handle.truncate(0);
    await handle.writeFile(data, "utf-8");
  } finally {
    await handle.close();
  }
}

/** Pending replaces per target file, so two replaces of one file never share its temp file. */
const replaceQueues = new Map<string, Promise<unknown>>();

/**
 * Replace a project file atomically: write "<name>.tmp" next to it, then rename it over the file,
 * both inside the same checked folder.
 * - A stale or planted temp entry is unlinked first. unlink removes a symlink or hard link itself,
 *   never what it points to, and the temp file is then created with O_EXCL.
 * - The file being replaced must be a regular file with one link, or missing, like writeInside.
 * - Replaces of the same file in this process run one after another.
 * - With keepOld, the file being replaced gets another name beside the new one,
 *   "<name>.unreadable-<time>-<random>", once the new one is written. Returns that path, relative to
 *   the project, or null when there was no file. The random part keeps two servers that do this at
 *   once from taking the same name.
 */
export async function replaceInside(
  root: string,
  relPath: string,
  data: string,
  { maxBytes, keepOld = false }: { maxBytes: number; keepOld?: boolean },
): Promise<string | null> {
  const key = path.resolve(root, relPath);
  const previous = replaceQueues.get(key) ?? Promise.resolve();
  // The earlier replace reports its own failure to its own caller; this one runs either way.
  const run = previous.catch(() => undefined).then(() => replaceInsideNow(root, relPath, data, maxBytes, keepOld));
  replaceQueues.set(key, run);
  try {
    return await run;
  } finally {
    if (replaceQueues.get(key) === run) replaceQueues.delete(key);
  }
}

async function replaceInsideNow(root: string, relPath: string, data: string, maxBytes: number, keepOld: boolean): Promise<string | null> {
  const bytes = Buffer.byteLength(data, "utf-8");
  if (bytes > maxBytes) {
    throw new ContainedPathError(relPath, "too-large", `${relPath} would be ${bytes} bytes, over the ${maxBytes}-byte limit.`);
  }
  const { relDir, name } = splitFile(relPath);
  return withDirInside(root, relDir, true, async (dir) => {
    const finalPath = `${dir.base}/${name}`;
    const tempName = `${name}.tmp`;
    const tempPath = `${dir.base}/${tempName}`;

    const exists = await assertRegularOrMissing(finalPath, relPath);
    if (exists) {
      const stat = await fs.lstat(finalPath);
      if (stat.nlink > 1) throw hardLinked(relPath);
    }
    try {
      const temp = await fs.lstat(tempPath);
      if (temp.isDirectory()) throw Object.assign(new Error(`EISDIR: ${tempName} is a folder`), { code: "EISDIR" });
      await fs.unlink(tempPath);
    } catch (error) {
      if (errnoCode(error) !== "ENOENT") throw error;
    }
    await writeIn(dir, tempName, relDir ? `${relDir}/${tempName}` : tempName, data, "create", maxBytes);
    let oldName: string | null = null;
    if (keepOld && exists) {
      oldName = `${name}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(6).toString("hex")}`;
      await fs.rename(finalPath, `${dir.base}/${oldName}`);
    }
    await fs.rename(tempPath, finalPath);
    return oldName && relDir ? `${relDir}/${oldName}` : oldName;
  });
}

/**
 * Read a project file, or null when it or a folder on the way to it does not exist. A symlink, a
 * hard link (it may be a file outside the project) and a file over the cap are refused.
 */
export async function readInside(root: string, relPath: string, { maxBytes }: { maxBytes: number }): Promise<string | null> {
  const { relDir, name } = splitFile(relPath);
  return withDirInside(root, relDir, false, async (dir) => {
    const filePath = `${dir.base}/${name}`;
    if (!(await assertRegularOrMissing(filePath, relPath))) return null;
    let handle;
    try {
      handle = await fs.open(filePath, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
    } catch (error) {
      if (errnoCode(error) === "ELOOP") throw notRegular(relPath);
      if (errnoCode(error) === "ENOENT") return null;
      throw error;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw notRegular(relPath);
      if (stat.nlink > 1) throw hardLinked(relPath);
      await dir.confirm(handle, name, relPath);
      return (await readUpTo(handle, relPath, stat.size, maxBytes)).toString("utf-8");
    } finally {
      await handle.close();
    }
  });
}

/** Cap for project files that are only read: far above any real one, far below what hurts the server. */
export const MAX_PROJECT_READ_BYTES = 64 * 1024 * 1024;

/** The same for each file of a folder that is read as a whole, where many can add up. */
export const MAX_LISTED_FILE_BYTES = 1024 * 1024;

/**
 * Read a project file that may be reached through a link: one that is never written (package.json, a
 * coverage report) or whose writer refuses links itself (governance.json). It must end in a regular
 * file and the read stops at the cap, so a link to a device or a pipe cannot hang the server or fill
 * its memory. Throws ENOENT when missing.
 */
export async function readCapped(filePath: string, options: { maxBytes?: number } = {}): Promise<string> {
  return (await readCappedBytes(filePath, options)).toString("utf-8");
}

/** readCapped, as bytes: for a caller that must know whether the file is valid UTF-8. */
export async function readCappedBytes(filePath: string, { maxBytes = MAX_PROJECT_READ_BYTES }: { maxBytes?: number } = {}): Promise<Buffer> {
  if (!(await fs.stat(filePath)).isFile()) throw notRegular(filePath);
  const handle = await fs.open(filePath, constants.O_RDONLY | NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw notRegular(filePath);
    return await readUpTo(handle, filePath, stat.size, maxBytes);
  } finally {
    await handle.close();
  }
}

/**
 * The path of absPath relative to root, refusing one outside it. For callers that are handed an
 * absolute path: pass the result to the functions above, which then check what is on disk.
 */
export function relInside(root: string, absPath: string): string {
  const rel = path.relative(path.resolve(root), path.resolve(root, absPath));
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new ContainedPathError(absPath, "outside-project", `${absPath} is not a path inside ${root}.`);
  }
  return rel.split(path.sep).join("/");
}

/** Folders deeper than this are not removed: each level holds one folder open. */
const MAX_REMOVE_DEPTH = 256;

/**
 * Remove an entry of an open folder and everything in it. fs.rm works by path, so a folder swapped
 * for a symlink while it runs would lead it outside; here every level is opened without following a
 * link and its entries are removed through it.
 */
async function removeTree(base: string, real: string, name: Buffer, depth: number): Promise<void> {
  // Names are kept as bytes: one that is not UTF-8 would be looked up as another name.
  const entry = Buffer.concat([Buffer.from(`${base}/`), name]);
  const entryReal = path.join(real, name.toString());
  try {
    if (!(await fs.lstat(entry)).isDirectory()) return await fs.unlink(entry);
    if (depth >= MAX_REMOVE_DEPTH) throw new Error(`${entryReal} is nested too deeply to remove.`);
    const held = await fs.open(entry, constants.O_RDONLY | DIRECTORY | NOFOLLOW);
    try {
      const heldBase = `/proc/self/fd/${held.fd}`;
      for (const child of await fs.readdir(heldBase, { encoding: "buffer" })) await removeTree(heldBase, entryReal, child, depth + 1);
    } finally {
      await held.close();
    }
    await fs.rmdir(entry);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return; // already gone
    throw withRealPath(error, base, real);
  }
}

/**
 * Remove a project file, or a folder with recursive, inside a checked folder. Returns false when it
 * or a folder on the way to it does not exist.
 * - The folders on the way are checked like writeInside's and never created.
 * - A symlink or hard link is removed itself; what it points to is left alone.
 * - A folder is removed only with recursive. Symlinks inside it are removed, not followed.
 */
export async function removeInside(root: string, relPath: string, { recursive = false } = {}): Promise<boolean> {
  const parts = relParts(relPath);
  const name = parts.pop();
  if (!name) throw new ContainedPathError(relPath, "outside-project", `${relPath} names nothing inside the project.`);
  const removed = await withDirInside(root, parts.join("/"), false, async (dir) => {
    const target = `${dir.base}/${name}`;
    let stat;
    try {
      stat = await fs.lstat(target);
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return false;
      throw error;
    }
    if (stat.isDirectory()) {
      if (!recursive) throw Object.assign(new Error(`EISDIR: ${relPath} is a folder`), { code: "EISDIR" });
      if (await hasProcFd()) await removeTree(dir.base, dir.real, Buffer.from(name), 0);
      else await fs.rm(target, { recursive: true, force: true });
    } else {
      await fs.unlink(target);
    }
    return true;
  });
  return removed ?? false;
}
