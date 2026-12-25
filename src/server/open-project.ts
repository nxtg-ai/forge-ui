/**
 * The one place where the server follows the project that is open, and where opening, closing and
 * saving take turns. RouteContext.projectRoot says which project is open; the vision and the governance
 * keep their own folder and have to be told. While that is under way, a save could pass the check for
 * one project and end in the other, so nothing else runs in between.
 *
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import { realpath } from "node:fs/promises";
import type { NextFunction, Request, Response } from "express";
import type { RouteContext } from "./route-context";
import { getLogger } from "../utils/logger";

const logger = getLogger("OpenProject");

type Projects = Pick<RouteContext, "runspaceManager">;
type Followers = Pick<RouteContext, "projectRoot" | "runspaceManager" | "governanceStateManager" | "visionSystem" | "broadcast">;

/** What a save gets as an answer when its text was written for a project that is not the open one. */
export const OTHER_PROJECT = "Another project is open now, so nothing was saved.";

/** The last turn of each list of projects. Its own object, because a context can be extended by another. */
const lastTurns = new WeakMap<object, Promise<unknown>>();
const ended = new WeakSet<object>();

/** Run this once everything before it is done, whether that worked or not. Never from inside a turn. */
export function inTurn<T>(ctx: Projects, work: () => Promise<T>): Promise<T> {
  if (ended.has(ctx.runspaceManager)) return Promise.reject(new Error("forge-ui is stopping, so nothing was saved."));
  const turn = (lastTurns.get(ctx.runspaceManager) ?? Promise.resolve()).then(work, work);
  lastTurns.set(ctx.runspaceManager, turn.catch(() => undefined));
  return turn;
}

/**
 * The last turn, when the server stops: after the saves that are under way. A later one is refused, because
 * then no project is open any more and it would end in the start folder.
 */
export function lastTurn<T>(ctx: Projects, work: () => Promise<T>): Promise<T> {
  const turn = inTurn(ctx, work);
  ended.add(ctx.runspaceManager);
  return turn;
}

/**
 * A route that opens, closes or changes a project, or saves something in the open one. The turn ends
 * with the handler and not with the answer: a window that goes away does not stop a save.
 */
export const takingTurns =
  (ctx: Projects, handler: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    void inTurn(ctx, () => handler(req, res)).catch(next);

/** Point the vision and the governance at the open project, and tell every window. `write`: also create what is missing. */
export async function followOpenProject(ctx: Followers, { write = true } = {}): Promise<void> {
  const root = ctx.projectRoot;
  ctx.governanceStateManager.setProjectRoot(root);
  ctx.visionSystem.setProjectRoot(root);
  // Neither may keep the project from being open. Null clears what the windows show of the one before.
  const orNull = async <T>(what: string, load: () => Promise<T>): Promise<T | null> => {
    try {
      return await load();
    } catch (error) {
      logger.warn(`The ${what} of the open project was not loaded`, { error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  };
  await orNull("vision", () => ctx.visionSystem.initialize());
  ctx.broadcast("governance.update", await orNull("governance", () => (write ? ctx.governanceStateManager.prepare() : ctx.governanceStateManager.readState())));
  ctx.broadcast("vision.change", ctx.visionSystem.getVisionForClient());
}

/**
 * Run a change that can open or close a project, within a turn. When another folder is open after it, the
 * server follows, also when the change failed half way. When it is the same folder, nothing is written
 * there, unless the change was to open it (`always`).
 */
export async function followingAfter<T>(ctx: Followers, change: () => Promise<T>, { always = false } = {}): Promise<T> {
  const openNow = () => ctx.runspaceManager.getActiveRunspace() ?? null;
  const before = { root: ctx.projectRoot, id: openNow()?.id };
  let opened = false;
  try {
    const result = await change();
    opened = always;
    return result;
  } finally {
    // The same folder can be open by another path, a link in the list. Then nothing is missing in it.
    const same = async () => (await realpath(before.root).catch(() => 0)) === (await realpath(ctx.projectRoot).catch(() => 1));
    if (opened) await followOpenProject(ctx);
    else if (ctx.projectRoot !== before.root) await followOpenProject(ctx, { write: !(await same()) });
    // The windows ask again on this, so it comes last.
    const runspace = openNow();
    if (opened || runspace?.id !== before.id) ctx.broadcast("runspace.activated", { runspaceId: runspace?.id ?? null, runspace });
  }
}
