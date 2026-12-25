import { useRef, useState } from "react";
import { getOpenFolder } from "../services/open-folder";

/** What was typed into a panel and not saved yet. A panel is taken away when it closes, also when the window gets narrow. */
const drafts = new Map<string, string>();

/**
 * The text of a field in a panel. It is still there when the panel opens again in the same project.
 * `writtenFor` is the folder of the project that was open at the first letter; the draft belongs to it.
 */
export function useDraft(field: string) {
  const keyOf = (folder: string | undefined) => JSON.stringify([field, folder]);
  const writtenFor = useRef(getOpenFolder());
  const [text, show] = useState(() => drafts.get(keyOf(writtenFor.current)) ?? "");
  const setText = (next: string) => {
    if (!text) writtenFor.current = getOpenFolder();
    if (next) drafts.set(keyOf(writtenFor.current), next);
    else drafts.delete(keyOf(writtenFor.current));
    show(next);
  };
  return { text, setText, writtenFor, forget: () => drafts.delete(keyOf(writtenFor.current)) };
}
