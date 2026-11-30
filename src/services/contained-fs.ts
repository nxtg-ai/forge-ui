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
 * - The file is opened with O_NOFOLLOW and without O_TRUNC. It must be a regular file with one
 *   link before anything is written. Only then is it truncated.
 * - Every write and read has a byte cap.
 *
 * O_NOFOLLOW is 0 where the platform has none (Windows); the lstat checks still run there. A
 * process that swaps a folder for a symlink between the check and the open can still race this;
 * the case covered is a project whose files were already in place.
 *
 * NEXUS: GHSA-c6cm-5wpm-gx44, DIRECTIVE-NXTG-20261130-03.
 */

import * as fs from "fs/promises";
import * as path from "path";

// fs/promises, not "fs": the unit-test setup mocks "fs" (src/test/setup.ts).
const { constants } = fs;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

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

/**
 * Walk from the project root to relDir, creating missing folders one level at a time. Returns the
 * absolute folder path, or null when create is false and a folder is missing.
 */
export async function ensureDirInside(root: string, relDir: string, { create = true } = {}): Promise<string | null> {
  // The project root itself is the configured folder, so it is trusted and may be created.
  if (create) await fs.mkdir(root, { recursive: true });
  let rootReal: string;
  try {
    rootReal = await fs.realpath(root);
  } catch (error) {
    if (!create && errnoCode(error) === "ENOENT") return null;
    throw error;
  }
  let current = rootReal;
  let walked = "";
  for (const part of relParts(relDir)) {
    current = path.join(current, part);
    walked = walked ? `${walked}/${part}` : part;
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if (errnoCode(error) !== "ENOENT") throw error;
      if (!create) return null;
      try {
        await fs.mkdir(current);
      } catch (mkdirError) {
        if (errnoCode(mkdirError) !== "EEXIST") throw mkdirError;
      }
      stat = await fs.lstat(current);
    }
    if (stat.isSymbolicLink()) {
      throw new ContainedPathError(walked, "symlink-folder", `${walked} is a symlink. forge-ui writes only into real folders inside the project.`);
    }
    if (!stat.isDirectory()) {
      throw new ContainedPathError(walked, "not-a-folder", `${walked} is not a folder (ENOTDIR).`);
    }
  }
  if (!isInside(rootReal, await fs.realpath(current))) {
    throw new ContainedPathError(relDir, "outside-project", `${relDir} resolves outside the project.`);
  }
  return current;
}

function notRegular(relPath: string): ContainedPathError {
  return new ContainedPathError(
    relPath,
    "not-a-regular-file",
    `${relPath} is not a regular file (it is a symlink, a folder or similar). forge-ui writes only to a regular ${relPath} in the project folder.`,
  );
}

function hardLinked(relPath: string): ContainedPathError {
  return new ContainedPathError(relPath, "hard-link", `${relPath} has more than one hard link, so writing it would change another file too.`);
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
  const parts = relParts(relPath);
  const name = parts.pop();
  if (!name) throw new ContainedPathError(relPath, "not-a-regular-file", `${relPath} names no file.`);
  const dir = (await ensureDirInside(root, parts.join("/"))) as string;
  const filePath = path.join(dir, name);

  await assertRegularOrMissing(filePath, relPath);
  const flags =
    constants.O_WRONLY |
    constants.O_CREAT |
    NOFOLLOW |
    (mode === "create" ? constants.O_EXCL : 0) |
    (mode === "append" ? constants.O_APPEND : 0);
  let handle;
  try {
    handle = await fs.open(filePath, flags, 0o644);
  } catch (error) {
    if (errnoCode(error) === "ELOOP") throw notRegular(relPath);
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw notRegular(relPath);
    if (stat.nlink > 1) throw hardLinked(relPath);
    if (mode === "append" && stat.size + bytes > maxBytes) {
      throw new ContainedPathError(relPath, "too-large", `${relPath} would grow past the ${maxBytes}-byte limit.`);
    }
    if (mode === "replace") await handle.truncate(0);
    await handle.writeFile(data, "utf-8");
  } finally {
    await handle.close();
  }
}

/** Pending replaces per target file, so two replaces of one file never share its temp file. */
const replaceQueues = new Map<string, Promise<void>>();

/**
 * Replace a project file atomically: write "<name>.tmp" next to it, then rename it over the file,
 * both inside the same checked folder.
 * - A stale or planted temp entry is unlinked first. unlink removes a symlink or hard link itself,
 *   never what it points to, and the temp file is then created with O_EXCL.
 * - The file being replaced must be a regular file with one link, or missing, like writeInside.
 * - Replaces of the same file in this process run one after another.
 */
export async function replaceInside(root: string, relPath: string, data: string, { maxBytes }: { maxBytes: number }): Promise<void> {
  const key = path.resolve(root, relPath);
  const previous = replaceQueues.get(key) ?? Promise.resolve();
  // The earlier replace reports its own failure to its own caller; this one runs either way.
  const run = previous.catch(() => undefined).then(() => replaceInsideNow(root, relPath, data, maxBytes));
  replaceQueues.set(key, run);
  try {
    await run;
  } finally {
    if (replaceQueues.get(key) === run) replaceQueues.delete(key);
  }
}

async function replaceInsideNow(root: string, relPath: string, data: string, maxBytes: number): Promise<void> {
  const parts = relParts(relPath);
  const name = parts.pop();
  if (!name) throw new ContainedPathError(relPath, "not-a-regular-file", `${relPath} names no file.`);
  const relDir = parts.join("/");
  const dir = await ensureDirInside(root, relDir);
  if (dir === null) throw new ContainedPathError(relDir, "not-a-folder", `${relDir} is missing.`);
  const finalPath = path.join(dir, name);
  const tempName = `${name}.tmp`;
  const tempPath = path.join(dir, tempName);

  if (await assertRegularOrMissing(finalPath, relPath)) {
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
  await writeInside(root, relDir ? `${relDir}/${tempName}` : tempName, data, { mode: "create", maxBytes });
  await fs.rename(tempPath, finalPath);
}

/** Read a project file, or null when it or a folder on the way to it does not exist. */
export async function readInside(root: string, relPath: string, { maxBytes }: { maxBytes: number }): Promise<string | null> {
  const parts = relParts(relPath);
  const name = parts.pop();
  if (!name) throw new ContainedPathError(relPath, "not-a-regular-file", `${relPath} names no file.`);
  const dir = await ensureDirInside(root, parts.join("/"), { create: false });
  if (dir === null) return null;
  const filePath = path.join(dir, name);

  if (!(await assertRegularOrMissing(filePath, relPath))) return null;
  let handle;
  try {
    handle = await fs.open(filePath, constants.O_RDONLY | NOFOLLOW);
  } catch (error) {
    if (errnoCode(error) === "ELOOP") throw notRegular(relPath);
    if (errnoCode(error) === "ENOENT") return null;
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw notRegular(relPath);
    if (stat.size > maxBytes) {
      throw new ContainedPathError(relPath, "too-large", `${relPath} is ${stat.size} bytes, over the ${maxBytes}-byte limit.`);
    }
    return await handle.readFile("utf-8");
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

/**
 * Remove a project file, or a folder with recursive, inside a checked folder. Returns false when it
 * or a folder on the way to it does not exist.
 * - The folders on the way are checked like writeInside's and never created.
 * - A symlink or hard link is removed itself; what it points to is left alone.
 * - A folder is removed only with recursive. fs.rm does not follow symlinks inside it.
 */
export async function removeInside(root: string, relPath: string, { recursive = false } = {}): Promise<boolean> {
  const parts = relParts(relPath);
  const name = parts.pop();
  if (!name) throw new ContainedPathError(relPath, "outside-project", `${relPath} names nothing inside the project.`);
  const dir = await ensureDirInside(root, parts.join("/"), { create: false });
  if (dir === null) return false;
  const target = path.join(dir, name);
  let stat;
  try {
    stat = await fs.lstat(target);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return false;
    throw error;
  }
  if (stat.isDirectory()) {
    if (!recursive) throw Object.assign(new Error(`EISDIR: ${relPath} is a folder`), { code: "EISDIR" });
    await fs.rm(target, { recursive: true, force: true });
  } else {
    await fs.unlink(target);
  }
  return true;
}
