/**
 * The one place where the server follows the project that is open. RouteContext.projectRoot says which
 * one that is; the vision and the governance keep their own folder and have to be told. When a stop or
 * a delete left that out, a mission was saved in the project that was open before.
 *
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import type { RouteContext } from "./route-context";
import { getLogger } from "../utils/logger";

const logger = getLogger("OpenProject");

type Followers = Pick<RouteContext, "projectRoot" | "governanceStateManager" | "visionSystem" | "broadcast">;

/** Point the vision and the governance at the open project, and tell every window. */
export async function followOpenProject(ctx: Followers): Promise<void> {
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
  ctx.broadcast("governance.update", await orNull("governance", () => ctx.governanceStateManager.prepare()));
  ctx.broadcast("vision.change", ctx.visionSystem.getVisionForClient());
}
