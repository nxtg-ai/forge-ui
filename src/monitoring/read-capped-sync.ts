/**
 * readCapped (contained-fs.ts) for the few callers that must read in a constructor. Same rules: the
 * path may be a link, it must end in a regular file, and the read stops at the cap whatever size the
 * file reports. Apart from contained-fs.ts because that file uses fs/promises only.
 */
import * as fs from "fs";
import { ContainedPathError } from "../services/contained-fs";

const CHUNK_BYTES = 64 * 1024;

export function readCappedSync(filePath: string, { maxBytes }: { maxBytes: number }): string {
  const refuseUnlessFile = (stat: fs.Stats) => {
    if (!stat.isFile()) throw new ContainedPathError(filePath, "not-a-regular-file", `${filePath} is not a regular file.`);
    if (stat.size > maxBytes) tooLarge();
  };
  const tooLarge = (): never => {
    throw new ContainedPathError(filePath, "too-large", `${filePath} is over the ${maxBytes}-byte limit.`);
  };

  refuseUnlessFile(fs.statSync(filePath)); // before the open, so that a device is not even opened
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    refuseUnlessFile(stat);
    const parts: Buffer[] = [];
    let total = 0;
    for (;;) {
      const buffer = Buffer.allocUnsafe(Math.max(Math.min(stat.size, maxBytes) - total + 1, CHUNK_BYTES));
      let used = 0;
      while (used < buffer.length) {
        const bytesRead = fs.readSync(fd, buffer, used, Math.min(buffer.length - used, maxBytes - total + 1), null);
        if (bytesRead === 0) return Buffer.concat([...parts, buffer.subarray(0, used)]).toString("utf-8");
        used += bytesRead;
        total += bytesRead;
        if (total > maxBytes) tooLarge();
      }
      parts.push(buffer);
    }
  } finally {
    fs.closeSync(fd);
  }
}
