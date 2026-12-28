/**
 * The projects forge-ui knows, which one is open, and what a person can do with them.
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Runspace } from "../core/runspace";
import { apiClient } from "../services/api-client";
import { setOpenFolder } from "../services/open-folder";
import { wsManager } from "../services/ws-manager";

interface ProjectList {
  runspaces: Runspace[];
  activeRunspaceId: string | null;
  openFolder?: string;
  openFolderGone?: boolean;
}

export interface NewProject {
  name: string;
  path: string;
  /** Put the folder that is open now into the list too, so that there is a way back to it. */
  keepOpenFolder: boolean;
}

export interface CreatedProject {
  project: Runspace;
  /** It has no vision of its own yet, so there is nothing that the five steps could replace. */
  needsVision: boolean;
  /** The project was added and opened, but something beside it did not work. */
  warning?: string;
}

/** The last part of a path, as the name of a project. */
export const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).pop() ?? "";

const failed = (response: { error?: string }) => new Error(response.error || "The server did not answer");

export function useProjects() {
  const [list, setList] = useState<ProjectList>({ runspaces: [], activeRunspaceId: null });
  const [loading, setLoading] = useState(false);

  const newest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++newest.current;
    setLoading(true);
    const response = await apiClient.get<ProjectList>("/runspaces");
    if (mine !== newest.current) return; // a later question is under way, or answered
    if (response.success && response.data) {
      setList({ ...response.data, runspaces: response.data.runspaces ?? [] });
      setOpenFolder(response.data.openFolder);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
    // Another window can add, open, stop or remove one as well.
    const events = ["runspace.created", "runspace.activated", "runspace.updated", "runspace.deleted"];
    const stops = events.map((event) => wsManager.subscribe(event, () => void reload()));
    // What another window did while there was no connection sent no message to this one.
    let status = wsManager.getState().status;
    stops.push(wsManager.onStateChange((now) => {
      if (now.status === "connected" && status !== "connected") void reload();
      status = now.status;
    }));
    return () => stops.forEach((stop) => stop());
  }, [reload]);

  // The server tells when the folder went or came back, but it looks only every few seconds. A window that
  // asked in between would keep the line for ever.
  const gone = list.openFolderGone === true;
  useEffect(() => {
    if (!gone) return;
    const again = setInterval(() => void reload(), 5_000);
    return () => clearInterval(again);
  }, [gone, reload]);

  /** Every action throws the server's own sentence when it did not work. */
  const act = useCallback(
    async (response: Promise<{ success: boolean; error?: string }>) => {
      const result = await response;
      await reload();
      if (!result.success) throw failed(result);
    },
    [reload],
  );
  const switchTo = useCallback((id: string) => act(apiClient.post(`/runspaces/${id}/switch`, {})), [act]);
  const start = useCallback((id: string) => act(apiClient.post(`/runspaces/${id}/start`, {})), [act]);
  const stop = useCallback((id: string) => act(apiClient.post(`/runspaces/${id}/stop`, {})), [act]);
  const remove = useCallback((id: string) => act(apiClient.delete(`/runspaces/${id}`)), [act]);

  const openFolder = list.openFolder ?? "";
  const create = useCallback(
    async ({ name, path, keepOpenFolder }: NewProject): Promise<CreatedProject> => {
      const added = await apiClient.post<Runspace>("/runspaces", { name, path });
      if (!added.success || !added.data) throw failed(added);
      const warnings: string[] = [];
      if (keepOpenFolder) {
        const kept = await apiClient.post<Runspace>("/runspaces", { name: folderName(openFolder), path: openFolder });
        if (!kept.success) warnings.push(`${openFolder} is not in the list: ${kept.error}`);
      }
      await switchTo(added.data.id);
      // Asked only after the switch, so the answer is about the new project.
      const vision = await apiClient.get<{ isSample?: boolean } | null>("/vision");
      if (!vision.success) warnings.push(`Its vision could not be read: ${vision.error}`);
      return {
        project: added.data,
        needsVision: vision.success && (!vision.data || vision.data.isSample === true),
        ...(warnings.length ? { warning: warnings.join(" ") } : {}),
      };
    },
    [openFolder, switchTo],
  );

  const activeProject = list.runspaces.find((project) => project.id === list.activeRunspaceId) ?? null;
  /** The folder that is open now is in the list, so there is a way back to it. */
  const openFolderListed = list.runspaces.some((project) => project.path === openFolder);
  /** What the open project is called on every page. A folder that is not in the list goes by its own name. */
  const openName = activeProject?.displayName ?? folderName(openFolder);
  return { projects: list.runspaces, activeProject, openName, openFolder, openFolderListed, openFolderGone: gone, loading, reload, switchTo, start, stop, remove, create };
}
