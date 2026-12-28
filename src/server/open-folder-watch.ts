/**
 * Whether the folder of the open project is still there. A person can move or delete it while forge-ui
 * runs; the windows say so then, and nothing makes it anew. NEXUS: GoPMO 1.18.7.7.38.
 */
import { stat } from "node:fs/promises";

export const folderIsThere = (folder: string): Promise<boolean> =>
  stat(folder).then((found) => found.isDirectory(), () => false);

/** Look every few seconds, and call `changed` when the folder went or came back. Returns the end of it. */
export function watchOpenFolder(openFolder: () => string, changed: () => void, everyMs = 10_000): () => void {
  let known: { folder: string; there: boolean } | null = null;
  const timer = setInterval(async () => {
    const folder = openFolder();
    const there = await folderIsThere(folder);
    // Another project was opened: its windows have asked for it already, so only a missing folder is news.
    const before = known?.folder === folder ? known.there : true;
    known = { folder, there };
    if (there !== before) changed();
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
