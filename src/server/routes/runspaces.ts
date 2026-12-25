/**
 * Runspace Routes
 *
 * Handles all runspace management endpoints including:
 * - CRUD operations for runspaces
 * - Lifecycle management (start, stop, suspend)
 * - Active runspace switching
 * - Health checks
 */

import express from "express";
import type { RouteContext } from "../route-context";
import { getLogger } from "../../utils/logger";
import { rateLimit, writeLimiter } from "../middleware";
import { ProjectInputError } from "../../core/runspace-manager";
import { followOpenProject } from "../open-project";

const logger = getLogger("RunspaceRoutes");

export function createRunspaceRoutes(ctx: RouteContext): express.Router {
  const router = express.Router();

  /** Run a change that can close the open project. When it did, the server and every window follow. */
  const closing = async (id: string, change: () => Promise<void>) => {
    const wasOpen = ctx.runspaceManager.getActiveRunspace()?.id === id;
    try {
      await change();
    } finally {
      if (wasOpen && ctx.runspaceManager.getActiveRunspace()?.id !== id) {
        await followOpenProject(ctx);
        ctx.broadcast("runspace.activated", { runspaceId: null, runspace: null });
      }
    }
  };

  // POST / - create runspace
  router.post("/", rateLimit(writeLimiter), async (req, res) => {
    try {
      const config = req.body;
      const runspace = await ctx.runspaceManager.createRunspace(config);
      ctx.broadcast("runspace.created", runspace);
      res.json({
        success: true,
        data: runspace,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(error instanceof ProjectInputError ? 400 : 500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // GET / - list all
  router.get("/", async (req, res) => {
    try {
      const runspaces = ctx.runspaceManager.getAllRunspaces();
      const activeRunspace = ctx.runspaceManager.getActiveRunspace();
      res.json({
        success: true,
        data: {
          runspaces,
          activeRunspaceId: activeRunspace?.id || null,
          // The folder that is open now, also when it is not in the list.
          openFolder: ctx.projectRoot,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // GET /:id - get by id
  router.get("/:id", async (req, res) => {
    try {
      const { id } = req.params;
      const runspace = ctx.runspaceManager.getRunspace(id);
      if (!runspace) {
        return res.status(404).json({
          success: false,
          error: `Runspace not found: ${id}`,
          timestamp: new Date().toISOString(),
        });
      }
      res.json({
        success: true,
        data: runspace,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // PUT /:id - update
  router.put("/:id", async (req, res) => {
    try {
      const { id } = req.params;
      const updates = req.body;
      const runspace = await ctx.runspaceManager.updateRunspace(id, updates);
      ctx.broadcast("runspace.updated", runspace);
      res.json({
        success: true,
        data: runspace,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // DELETE /:id - delete
  router.delete("/:id", rateLimit(writeLimiter), async (req, res) => {
    try {
      const id = String(req.params.id);
      const { deleteFiles } = req.query;
      await closing(id, () => ctx.runspaceManager.deleteRunspace(id, deleteFiles === "true"));
      ctx.broadcast("runspace.deleted", { runspaceId: id });
      res.json({
        success: true,
        data: { deleted: true },
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // POST /:id/switch - switch active
  router.post("/:id/switch", rateLimit(writeLimiter), async (req, res) => {
    try {
      const id = String(req.params.id);
      await ctx.runspaceManager.switchRunspace(id);
      const runspace = ctx.runspaceManager.getActiveRunspace();

      await followOpenProject(ctx);
      ctx.broadcast("runspace.activated", { runspaceId: id, runspace });

      res.json({
        success: true,
        data: runspace,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // POST /:id/start - start
  router.post("/:id/start", async (req, res) => {
    try {
      const { id } = req.params;
      await ctx.runspaceManager.startRunspace(id);
      const runspace = ctx.runspaceManager.getRunspace(id);
      ctx.broadcast("runspace.updated", runspace);
      res.json({
        success: true,
        data: runspace,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // POST /:id/stop - stop
  router.post("/:id/stop", rateLimit(writeLimiter), async (req, res) => {
    try {
      const id = String(req.params.id);
      await closing(id, () => ctx.runspaceManager.stopRunspace(id));
      const runspace = ctx.runspaceManager.getRunspace(id);
      ctx.broadcast("runspace.updated", runspace);
      res.json({
        success: true,
        data: runspace,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // POST /:id/suspend - suspend
  router.post("/:id/suspend", async (req, res) => {
    try {
      const { id } = req.params;
      await ctx.runspaceManager.suspendRunspace(id);
      const runspace = ctx.runspaceManager.getRunspace(id);
      ctx.broadcast("runspace.suspended", { runspaceId: id });
      res.json({
        success: true,
        data: runspace,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // GET /:id/health - health
  router.get("/:id/health", async (req, res) => {
    try {
      const { id } = req.params;
      const health = await ctx.runspaceManager.getRunspaceHealth(id);
      res.json({
        success: true,
        data: health,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  return router;
}
