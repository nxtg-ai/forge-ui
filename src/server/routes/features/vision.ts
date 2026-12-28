/**
 * Vision Routes - Project vision CRUD and alignment checking
 */

import express from "express";
import type { RouteContext } from "../../route-context";
import type { VisionUpdate } from "../../../types/vision";
import {
  rateLimit,
  writeLimiter,
  validateRequest,
  visionCaptureSchema,
  visionUpdateSchema,
} from "../../middleware";
import { OTHER_PROJECT, takingTurns } from "../../open-project";
import { VisionExistsError } from "../../../core/vision";

export function createVisionRoutes(ctx: RouteContext): express.Router {
  const router = express.Router();

  router.get("/", async (req, res) => {
    try {
      const known = ctx.visionSystem.isHealthy();
      const before = ctx.visionSystem.getCurrentVision();
      const now = await ctx.visionSystem.getVision();
      const vision = ctx.visionSystem.getVisionForClient();
      // The file was changed outside: the other windows ask again too. An unchanged file gives the same object, so this ends.
      if (known && now !== before) ctx.broadcast("vision.change", vision);
      res.json({
        success: true,
        data: vision,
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

  router.put(
    "/",
    rateLimit(writeLimiter),
    validateRequest(visionUpdateSchema),
    takingTurns(ctx, async (req, res) => {
      try {
        // The parsed body: only the schema's fields, never unknown request keys.
        const { forFolder, onlyIfNone, ...updates } = visionUpdateSchema.parse(req.body);
        if (forFolder !== undefined && forFolder !== ctx.projectRoot) {
          return res.status(409).json({
            success: false,
            error: OTHER_PROJECT,
            timestamp: new Date().toISOString(),
          });
        }
        await ctx.visionSystem.updateVision(updates as unknown as VisionUpdate, { onlyIfNone });
        const vision = ctx.visionSystem.getVisionForClient();
        ctx.broadcast("vision.change", vision);
        res.json({
          success: true,
          data: vision,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        res.status(error instanceof VisionExistsError ? 409 : message.startsWith("Invalid vision data") ? 400 : 500).json({
          success: false,
          error: message,
          timestamp: new Date().toISOString(),
        });
      }
    }),
  );

  router.post(
    "/capture",
    rateLimit(writeLimiter),
    validateRequest(visionCaptureSchema),
    takingTurns(ctx, async (req, res) => {
      try {
        const { text } = visionCaptureSchema.parse(req.body);
        await ctx.visionSystem.captureVision(text);
        const vision = ctx.visionSystem.getVisionForClient();
        ctx.broadcast("vision.change", vision);
        res.json({
          success: true,
          data: vision,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        res.status(message.startsWith("Invalid vision data") ? 400 : 500).json({
          success: false,
          error: message,
          timestamp: new Date().toISOString(),
        });
      }
    }),
  );

  router.get("/history", async (req, res) => {
    try {
      const history = await ctx.visionSystem.getVisionHistory();
      res.json({
        success: true,
        data: history.map((event: Record<string, unknown>) => ({
          id: event.id,
          timestamp: event.timestamp,
          type: event.type,
          actor: event.actor || "system",
          summary: event.type === "created" ? "Vision created" :
                   event.type === "updated" ? "Vision updated" :
                   event.type === "goal-added" ? "Goal added" :
                   event.type === "goal-completed" ? "Goal completed" :
                   event.type === "focus-changed" ? "Focus changed" : "Unknown event",
          version: event.newVersion || event.previousVersion || "1.0",
        })),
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

  router.post("/alignment", async (req, res) => {
    try {
      const { decision } = req.body;
      const result = await ctx.visionSystem.checkAlignment({
        id: `check-${Date.now()}`,
        type: "user-check",
        description: decision,
        impact: "medium",
        rationale: decision,
      });
      res.json({
        success: true,
        data: {
          decision,
          aligned: result.aligned,
          checked: result.checked,
          score: result.score,
          violations: result.violations?.map((v: { reason?: string; principle?: string }) => v.reason || v.principle),
          suggestions: result.suggestions,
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

  return router;
}
