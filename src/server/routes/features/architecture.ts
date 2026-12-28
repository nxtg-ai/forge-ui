/**
 * Architecture Routes - the architecture decisions of the open project (GoPMO 1.18.7.7.24)
 */

import express from "express";
import { z } from "zod";
import type { RouteContext } from "../../route-context";
import { rateLimit, validateRequest, writeLimiter } from "../../middleware";
import { OTHER_PROJECT, takingTurns } from "../../open-project";
import { DecisionError, proposalSchema } from "../../../services/decision-store";

/**
 * The folder of the project that the person had on the screen. Nothing is saved when another one is open by
 * now, and it has to be named: two projects can hold a decision with the same id.
 */
const forFolder = z.string().min(1).max(4096);
const proposeSchema = proposalSchema.extend({ forFolder });
const settleSchema = z.object({ forFolder });

function failed(res: express.Response, error: unknown): void {
  res.status(error instanceof DecisionError ? error.status : 500).json({
    success: false,
    error: error instanceof Error ? error.message : "Unknown error",
    timestamp: new Date().toISOString(),
  });
}

function otherProject(res: express.Response): void {
  res.status(409).json({ success: false, error: OTHER_PROJECT, timestamp: new Date().toISOString() });
}

export function createArchitectureRoutes(ctx: RouteContext): express.Router {
  const router = express.Router();

  router.get("/decisions", async (req, res) => {
    try {
      const folder = ctx.projectRoot;
      const { decisions, unreadable, notShown } = await ctx.coordinationService.getArchitectureDecisions(folder);
      res.json({
        success: true,
        data: decisions,
        folder,
        unreadable,
        notShown,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      failed(res, error);
    }
  });

  router.post(
    "/propose",
    rateLimit(writeLimiter),
    validateRequest(proposeSchema),
    takingTurns(ctx, async (req, res) => {
      try {
        // The parsed body: only the schema's fields, never unknown request keys.
        const { forFolder: writtenFor, ...proposal } = proposeSchema.parse(req.body);
        if (writtenFor !== ctx.projectRoot) return otherProject(res);
        const result = await ctx.coordinationService.proposeArchitectureDecision(ctx.projectRoot, proposal);
        ctx.broadcast("decision.made", result);
        res.json({ success: true, data: result, timestamp: new Date().toISOString() });
      } catch (error) {
        failed(res, error);
      }
    }),
  );

  const settle = (work: (decisionId: string) => Promise<unknown>) =>
    takingTurns(ctx, async (req, res) => {
      try {
        if (settleSchema.parse(req.body).forFolder !== ctx.projectRoot) return otherProject(res);
        const result = await work(String(req.params.decisionId));
        ctx.broadcast("decision.made", result);
        res.json({ success: true, data: result, timestamp: new Date().toISOString() });
      } catch (error) {
        failed(res, error);
      }
    });

  router.post("/decisions/:decisionId/approve", rateLimit(writeLimiter), validateRequest(settleSchema), settle((id) => ctx.coordinationService.approveArchitectureDecision(ctx.projectRoot, id)));
  router.post("/decisions/:decisionId/reject", rateLimit(writeLimiter), validateRequest(settleSchema), settle((id) => ctx.coordinationService.rejectArchitectureDecision(ctx.projectRoot, id)));

  return router;
}
