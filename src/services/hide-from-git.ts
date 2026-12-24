/**
 * Keeps files that forge-ui writes for itself out of the project's git status, so that opening a
 * project does not look like a change to it. The .gitignore also hides itself. One that is there
 * already belongs to somebody else and stays as it is.
 *
 * NEXUS: GoPMO 1.18.7.7.22.
 */
import { writeInside } from "./contained-fs";

export async function hideFromGit(root: string, folder: string, names: readonly string[] = ["*"]): Promise<void> {
  try {
    await writeInside(root, `${folder}/.gitignore`, ["# Written by forge-ui, for its own files", ...names, ""].join("\n"), {
      mode: "create",
      maxBytes: 1024,
    });
  } catch {
    // There is one, or the folder is refused. The write of the file itself reports the second.
  }
}
