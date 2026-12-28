/**
 * NXTG-Forge API Server
 *
 * Thin orchestrator that initializes services, mounts route modules,
 * and manages the server lifecycle (WebSocket, PTY bridge, shutdown).
 *
 * All HTTP route handlers live in src/server/routes/*.ts modules.
 */

import express from "express";
import { createServer } from "http";
import { WebSocketServer, WebSocket } from "ws";
import cors from "cors";
import * as path from "path";
import { watch } from "fs";

import { ForgeOrchestrator } from "../core/orchestrator";
import { VisionSystem } from "../core/vision";
import { StateManager } from "../core/state";
import { CoordinationService } from "../core/coordination";
import { BootstrapService } from "../core/bootstrap";
import { MCPSuggestionEngine } from "../orchestration/mcp-suggestion-engine";
import { RunspaceManager } from "../core/runspace-manager";
import { GovernanceStateManager } from "../services/governance-state-manager";
import type { GovernanceState } from "../types/governance.types";
import { AgentWorkerPool } from "./workers";
import { DEFAULT_POOL_CONFIG } from "./workers/types";
import { estimateFrom } from "../types/health";
import { chosenPoolBackend } from "../adapters/backend-detector";
import { InitService } from "../services/init-service";
import { StatusService } from "../services/status-service";
import { ComplianceService } from "../services/compliance-service";
import { inTurn, lastTurn } from "./open-project";
import { cleanupPTYBridge, createPTYBridge } from "./pty-bridge";
import { openWindows } from "./open-windows";
import { watchOpenFolder } from "./open-folder-watch";
import {
  initSentryServer,
  captureException,
  setTag,
  addBreadcrumb,
  flushSentry,
} from "../monitoring/sentry";
import swaggerRouter from "./swagger";
import { createIntelligenceRoutes } from "./routes/intelligence.js";
import { getLogger } from "../utils/logger";
import { generalLimiter, writeLimiter, authLimiter, rateLimit } from "./middleware";
import type { RouteContext } from "./route-context";

// Route module factories
import { createGovernanceRoutes } from "./routes/governance";
import { createCommandRoutes } from "./routes/commands";
import { createWorkerRoutes, POOL_OFF } from "./routes/workers";
import { createRunspaceRoutes } from "./routes/runspaces";
import { createFeatureRoutes, validateWSAuthToken } from "./routes/features";
import { createForgeRoutes } from "./routes/forge";
import {
  authorize,
  isAllowedOrigin,
  getSecretFilePath,
  isLoopbackHost,
  loadOrCreateSecret,
  requireApiAuth,
  resolveBindHost,
} from "./auth/ui-auth";

const app = express();
const logger = getLogger("api-server");

// ============= Sentry Initialization =============

let sentryReady = false;
initSentryServer()
  .then((ready) => {
    sentryReady = ready;
    if (ready) {
      setTag("server", "api-server");
      addBreadcrumb({
        category: "lifecycle",
        message: "API server starting",
        level: "info",
      });
      logger.info("[Sentry] Error tracking ready");
    }
  })
  .catch((err) => {
    logger.warn("[Sentry] Initialization failed:", err);
  });

// ============= HTTP & WebSocket Servers =============

const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });

// ============= Core Service Initialization =============

const projectRoot = process.cwd();
const governanceStateManager = new GovernanceStateManager(projectRoot);
const visionSystem = new VisionSystem(projectRoot);
const coordinationService = new CoordinationService();
const orchestrator = new ForgeOrchestrator(visionSystem, coordinationService);
const stateManager = new StateManager();
const bootstrapService = new BootstrapService(stateManager);
const mcpSuggestionEngine = new MCPSuggestionEngine();
const runspaceManager = new RunspaceManager();
// Resolver, not a snapshot: status must follow the active runspace like every
// other route does (see ctx.projectRoot below), or a runspace switch leaves the
// dashboard reporting the previous project's health and identity.
const statusService = new StatusService(
  () => runspaceManager.getActiveRunspace()?.path ?? projectRoot,
);

// ============= Worker Pool (off unless FORGE_BACKEND switches it on) =============

let workerPool: AgentWorkerPool | null = null;

async function initializeWorkerPool(): Promise<void> {
  const backend = await chosenPoolBackend();
  if (!backend) {
    logger.info(POOL_OFF);
    return;
  }
  const config = { ...DEFAULT_POOL_CONFIG, spawnConfig: backend.getSpawnConfig() };
  workerPool = new AgentWorkerPool(config);
  await workerPool.initialize();
  logger.info(`Worker pool initialized with ${backend.name} backend`);
}

function getWorkerPool(): AgentWorkerPool | null {
  return workerPool;
}

// ============= WebSocket Connection Management =============

const clients = new Set<WebSocket>();
const windows = openWindows();

function broadcast(type: string, payload: unknown) {
  const message = JSON.stringify({
    type,
    payload,
    timestamp: new Date().toISOString(),
  });
  clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}

const isProduction = process.env.NODE_ENV === "production";

// Fail at startup, not on the first request, if the secret can't be loaded.
loadOrCreateSecret();

wss.on("connection", (ws, req) => {
  // Validate origin in all modes
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    logger.error(`[Security] Blocked WebSocket from unauthorized origin: ${origin}`);
    ws.send(JSON.stringify({ type: "error", error: "Unauthorized origin" }));
    ws.close();
    return;
  }

  // Require auth token in all modes
  const url = new URL(req.url!, `http://${req.headers.host}`);
  const token = url.searchParams.get("token");
  if (!validateWSAuthToken(token ?? undefined)) {
    logger.error("[Security] WebSocket connection rejected: invalid or missing token");
    ws.send(JSON.stringify({ type: "error", error: "Authentication required" }));
    ws.close();
    return;
  }

  clients.add(ws);
  windows.add(ws);
  logger.info("New WebSocket client connected (authenticated)");

  // Send initial state
  ws.send(
    JSON.stringify({
      type: "state.update",
      payload: stateManager.getState(),
      timestamp: new Date().toISOString(),
    }),
  );

  ws.on("message", (data) => {
    try {
      const message = JSON.parse(data.toString());
      // A failed handler (for example a state save the project refuses) is logged; it must not
      // become an unhandled rejection that stops the server.
      handleWSMessage(ws, message).catch((error: unknown) => {
        logger.error("WebSocket message handler failed:", error);
      });
    } catch (error) {
      logger.error("Invalid WebSocket message:", error);
    }
  });

  ws.on("close", () => {
    clients.delete(ws);
    logger.info("WebSocket client disconnected");
  });

  ws.on("error", (error) => {
    logger.error("WebSocket error:", error);
    clients.delete(ws);
  });
});

async function handleWSMessage(ws: WebSocket, message: Record<string, unknown>) {
  switch (message.type) {
    case "ping":
      ws.send(JSON.stringify({ type: "pong", timestamp: Date.now() }));
      break;

    case "state.update": {
      const updates = message.payload as Record<string, unknown>;
      // A page of an older version sends the same again after every answer: no save and no answer then.
      if (!stateManager.differs(updates)) break;
      await stateManager.updateState(updates);
      broadcast("state.update", stateManager.getState());
      break;
    }

    case "command.execute": {
      const result = await orchestrator.executeCommand(message.payload as string);
      ws.send(
        JSON.stringify({
          type: "command.result",
          payload: result,
          correlationId: message.correlationId,
        }),
      );
      break;
    }

    default:
      if (!["pong", "heartbeat"].includes(String(message.type || ""))) {
        logger.info(`Unknown message type: ${message.type}`);
      }
  }
}

// ============= Middleware =============

// Security headers
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-XSS-Protection", "1; mode=block");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; " +
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'; " +
      "style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: blob:; " +
      "font-src 'self' data:; " +
      "connect-src 'self' ws: wss:; " +
      "frame-ancestors 'none';",
  );
  next();
});

// CORS
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow same-origin requests (no origin header)
      if (!origin) return callback(null, true);
      if (isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      logger.warn(`[Security] Blocked CORS request from unauthorized origin: ${origin}`);
      // Decline without throwing: requireApiAuth answers 403 for /api, instead
      // of a CORS exception surfacing as a 500.
      callback(null, false);
    },
    credentials: true,
  }),
);

// Body parser + general rate limit
app.use(express.json({ limit: "1mb" }));
app.use(rateLimit(generalLimiter));

// Every /api route requires the per-install secret (header or session cookie)
// and an allow-listed or absent Origin. GHSA-rc7c-r55p-923j.
app.use("/api", requireApiAuth);

// ============= Pre-existing Route Modules =============

app.use(swaggerRouter);

// ============= Route Context =============

const ctx: RouteContext = {
  // Dynamic projectRoot: resolves to active runspace path, falls back to startup cwd
  get projectRoot() {
    const active = runspaceManager.getActiveRunspace();
    return active?.path ?? projectRoot;
  },
  orchestrator,
  visionSystem,
  stateManager,
  coordinationService,
  bootstrapService,
  mcpSuggestionEngine,
  runspaceManager,
  governanceStateManager,
  // Made for each use: the setup writes files, and they belong into the project that is open then.
  get initService() {
    return new InitService(this.projectRoot);
  },
  statusService,
  get complianceService() {
    return new ComplianceService(this.projectRoot);
  },
  getWorkerPool,
  broadcast,
  getWsClientCount: () => clients.size,
};

// ForgeRouteContext adds sentryReady (getter so it reflects async init)
const forgeCtx = Object.create(ctx, {
  sentryReady: { get: () => sentryReady, enumerable: true },
});

// ============= Mount Route Modules =============

/** Maps Router instances to their mount prefix for the duplicate route detector. */
const routerMountPaths = new WeakMap<express.Router, string>();

function mountRouter(prefix: string, router: express.Router): void {
  routerMountPaths.set(router, prefix);
  app.use(prefix, router);
}

mountRouter("/api/memory", createIntelligenceRoutes(ctx));
mountRouter("/api/governance", createGovernanceRoutes(ctx));
mountRouter("/api/commands", createCommandRoutes(ctx));
mountRouter("/api/workers", createWorkerRoutes(ctx));
mountRouter("/api/runspaces", createRunspaceRoutes(ctx));
mountRouter("/api", createFeatureRoutes(ctx));
mountRouter("/api", createForgeRoutes(forgeCtx));

// ============= Safeguard: Duplicate Route Detector =============

/** Express internal router layer — not part of the public API but stable across v4/v5. */
interface ExpressLayer {
  name?: string;
  route?: { path: string; methods: Record<string, boolean> };
  handle?: express.Router & { stack?: ExpressLayer[] };
}

function detectDuplicateRoutes(
  expressApp: express.Application,
  mounts: WeakMap<express.Router, string>,
): void {
  const seen = new Map<string, number>();
  const duplicates: string[] = [];

  // Express 5 exposes `app.router`; Express 4 used `app._router`.
  const appWithRouter = expressApp as express.Application & {
    router?: { stack?: ExpressLayer[] };
  };
  const stack: ExpressLayer[] = appWithRouter.router?.stack || [];
  for (const layer of stack) {
    // Top-level route directly on `app`
    if (layer.route) {
      const route = layer.route;
      for (const method of Object.keys(route.methods)) {
        const key = `${method.toUpperCase()} ${route.path}`;
        const count = (seen.get(key) || 0) + 1;
        seen.set(key, count);
        if (count > 1) duplicates.push(key);
      }
    }
    // Mounted router — only inspect one level deep (direct child routes)
    if (layer.name === "router" && layer.handle?.stack) {
      const prefix = (layer.handle && mounts.get(layer.handle)) || "";
      for (const subLayer of layer.handle.stack) {
        if (subLayer.route) {
          for (const method of Object.keys(subLayer.route.methods)) {
            const key = `${method.toUpperCase()} ${prefix}${subLayer.route.path}`;
            const count = (seen.get(key) || 0) + 1;
            seen.set(key, count);
            if (count > 1) duplicates.push(key);
          }
        }
      }
    }
  }

  if (duplicates.length > 0) {
    const msg = `FATAL: Duplicate routes detected! These routes are registered multiple times (second handler is DEAD CODE):\n  ${duplicates.join("\n  ")}`;
    logger.error(msg);
    throw new Error(msg);
  }

  logger.info(`Route integrity check passed: ${seen.size} unique routes, 0 duplicates`);
}

detectDuplicateRoutes(app, routerMountPaths);

// ============= WebSocket Upgrade Handler =============

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url!, `http://${request.headers.host}`);
  if (url.pathname === "/ws") {
    const decision = authorize(request);
    if (!decision.ok) {
      logger.warn(`[Security] Rejected /ws upgrade: ${decision.reason}`);
      socket.write(`HTTP/1.1 ${decision.status} ${decision.status === 401 ? "Unauthorized" : "Forbidden"}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  }
  // PTY bridge handles /terminal path in createPTYBridge
});

// ============= Governance File Watcher =============

let governanceWatcher: ReturnType<typeof watch> | null = null;
let constitutionWatcher: ReturnType<typeof watch> | null = null;

/**
 * Window for collapsing the multiple filesystem events a single atomic
 * write-and-rename produces into one broadcast. Long enough to absorb the
 * rename burst, short enough to stay live for the dashboard.
 */
const WATCH_COALESCE_MS = 40;

function setupGovernanceWatcher() {
  const onChange = async () => {
    try {
      const { state } = await governanceStateManager.loadOrCreateState();
      broadcast("governance.update", state);
      logger.info("[Governance] State change detected and broadcast to clients");
    } catch (error) {
      logger.error("[Governance] Failed to read state after change:", error);
    }
  };

  // Each watcher is isolated. Previously the runtime watcher ran unguarded and
  // FIRST, so its ENOENT on a legacy upgrade (no .forge/ yet) escaped past the
  // constitution watcher into the caller's non-fatal catch — leaving the server
  // healthy-looking with NEITHER watcher active for its whole life. One
  // watcher failing must never take the other down. (Codex re-gate 2, [P1].)
  /**
   * Watch the CONTAINING DIRECTORY and filter by basename — never the file.
   *
   * Both state files are written atomically (write temp, then rename over the
   * target), which REPLACES the inode. On Linux `fs.watch(file)` stays bound to
   * the old inode, so a file watcher goes deaf after the very first write —
   * i.e. our own atomic-write correctness silently killed the watcher. A
   * directory watch survives replacement because the directory inode is
   * stable. (Codex re-gate 3, [P1].)
   */
  const attach = (label: string, target: string) => {
    const dir = path.dirname(target);
    const base = path.basename(target);
    // A single rename emits several events ("rename" + "change"); coalesce so
    // one logical write produces exactly one broadcast.
    let pending: ReturnType<typeof setTimeout> | null = null;

    try {
      const w = watch(dir, (_eventType, filename) => {
        // Directory events include siblings and our own `.tmp` staging files;
        // only the target basename counts.
        if (!filename || path.basename(filename.toString()) !== base) return;
        if (pending) clearTimeout(pending);
        pending = setTimeout(() => {
          pending = null;
          void onChange();
        }, WATCH_COALESCE_MS);
        pending.unref?.();
      });
      logger.info(`[Governance] ${label} watcher active: ${target}`);
      return w;
    } catch (err: unknown) {
      logger.warn(`[Governance] ${label} watcher failed (non-fatal):`, {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };

  // Watch the RUNTIME file: since the runtime/config split, sentinel appends
  // and workstream progress land there, not in the versioned constitution.
  // Watching only .claude/governance.json would silently stop live dashboard
  // updates (DIRECTIVE-NXTG-20260718-04 item 3).
  governanceWatcher = attach(
    "runtime",
    path.join(projectRoot, ".forge/governance-runtime.json"),
  );

  // The constitution still changes when a human edits it — watch it too so a
  // directive/vision edit reaches clients without a restart.
  constitutionWatcher = attach(
    "constitution",
    path.join(projectRoot, ".claude/governance.json"),
  );
}

// ============= Server Startup =============

const PORT = Number(process.env.PORT) || 5051;
const HOST = resolveBindHost();

server.listen(PORT, HOST, async () => {
  logger.info(`NXTG-Forge API Server running on http://${HOST}:${PORT}`);
  logger.info(`WebSocket server available at ws://${HOST}:${PORT}/ws`);
  if (!isLoopbackHost(HOST)) {
    logger.warn(
      `[Security] FORGE_UI_HOST=${HOST}: the API and terminal are reachable from the network. ` +
        "Every request still needs the access token; keep it private.",
    );
  }
  // The path, never the secret.
  logger.info(
    `Sign-in required. Access token: ${process.env.FORGE_UI_SECRET ? "FORGE_UI_SECRET" : getSecretFilePath()} ` +
      "(or run: npx tsx src/server/auth/print-auth-url.ts)",
  );

  // Initialize services
  orchestrator.initialize();
  // A project whose vision files cannot be read safely must not stop the
  // server (GHSA-c6cm-5wpm-gx44 R2): log it and serve without them.
  visionSystem.initialize().catch((err: unknown) => {
    logger.warn("[Vision] Vision files not loaded (non-fatal):", {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  // Same for the state files under .claude/state and .forge/checkpoints.
  stateManager.initialize().catch((err: unknown) => {
    logger.warn("[State] State files not loaded (non-fatal):", {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  coordinationService.initialize();

  // In turn with the routes, which answer already: a project that is added now must not be lost.
  await inTurn(ctx, async () => {
    await runspaceManager.initialize();
    await runspaceManager.openStartFolder(projectRoot);
  });
  logger.info("RunspaceManager initialized");
  watchOpenFolder(() => ctx.projectRoot, () => broadcast("runspace.updated", runspaceManager.getActiveRunspace() ?? null));

  createPTYBridge(server, runspaceManager, windows.last);
  logger.info(`PTY Bridge initialized at ws://localhost:${PORT}/terminal`);

  // Load, migrate, or seed governance state (BEFORE the watcher so the file
  // exists). Only what is missing is created: a fresh clone has governance.json
  // but no .forge/, and keeps the project's own directive and vision (#153); a
  // file of governance-mcp's shape keeps that product's fields. writeState
  // leaves an unchanged governance.json byte-identical, so a normal boot does
  // not dirty the tree, and it never writes over one it cannot read whole.
  let governanceState: GovernanceState = governanceStateManager.createInitialState();
  try {
    await governanceStateManager.prepare((loaded) => {
      governanceState = loaded.state;
      if (loaded.found === "whole") logger.info("[Governance] Existing state loaded successfully");
      else if (loaded.found === "part") logger.info("[Governance] Part of the state found, keeping it and creating the rest...");
      else logger.info("[Governance] No valid state found, seeding initial state...");
    });
    logger.info("[Governance] State persisted (migrated foreign fields / seeded)");
  } catch (err: unknown) {
    // A refused read or write (a symlinked .claude or .forge, say) must not stop the
    // server (GHSA-c6cm-5wpm-gx44 R1/R2). Governance is served from memory.
    logger.warn("[Governance] State not written (non-fatal):", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  broadcast("governance.update", governanceState);

  // Materialize the runtime file BEFORE watchers are attached. On the legacy
  // single-file upgrade path the readState() above succeeds from the versioned
  // file alone, so the seed branch is skipped and .forge/ may not exist yet —
  // which used to make the runtime watcher throw ENOENT. (Codex re-gate 2.)
  try {
    const migrated = await governanceStateManager.ensureRuntimeState();
    if (migrated) {
      logger.info("[Governance] Runtime state materialized from legacy layout");
    }
  } catch (err: unknown) {
    logger.warn("[Governance] Runtime state ensure failed (non-fatal):", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Start watching governance files AFTER the runtime file is guaranteed
  try {
    setupGovernanceWatcher();
  } catch (err: unknown) {
    logger.warn("[Governance] File watcher failed (non-fatal):", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Initialize worker pool with auto-detected backend. Not awaited: the pool waits
  // for its workers to report ready, and nothing below depends on it (#130).
  initializeWorkerPool().catch((err: unknown) => {
    logger.warn("Worker pool initialization failed (non-fatal):", {
      error: err instanceof Error ? err.message : String(err),
    });
  });

  // Post startup sentinel log with live context
  try {
    const liveCtx = await statusService.getLiveContext();
    const { score, source, factors } = liveCtx.health;
    const health = score === null ? "not measured" : `${score} of 100${source === "estimate" ? `, ${estimateFrom(factors.length)}` : ""}`;
    await governanceStateManager.appendSentinelLog({
      type: "INFO",
      severity: "low",
      source: "api-server",
      message: liveCtx.git.notMeasured
        ? `Server started. Git: ${liveCtx.git.notMeasured} Health: ${health}`
        : `Server started on branch ${liveCtx.git.branch}, ${liveCtx.git.uncommittedCount} uncommitted files, health: ${health}`,
    });
  } catch (err: unknown) {
    logger.warn("Failed to post startup sentinel log:", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  logger.info("All services initialized successfully");
});

// ============= Graceful Shutdown =============

/** How long a page may take to answer that its connection closes, for example on a sleeping laptop. */
const LAST_CALL_MS = 3000;

process.on("SIGTERM", async () => {
  logger.info("SIGTERM received, closing server...");

  if (sentryReady) {
    logger.info("Flushing Sentry events...");
    await flushSentry(2000);
  }

  if (workerPool !== null) {
    await (workerPool as AgentWorkerPool).shutdown();
    logger.info("Worker pool shutdown complete");
  }

  await lastTurn(ctx, () => runspaceManager.shutdown());
  logger.info("RunspaceManager shutdown complete");

  if (governanceWatcher) {
    governanceWatcher.close();
    logger.info("Governance watcher closed");
  }

  if (constitutionWatcher) {
    constitutionWatcher.close();
    logger.info("Constitution watcher closed");
  }

  generalLimiter.cleanup();
  writeLimiter.cleanup();
  authLimiter.cleanup();
  logger.info("Rate limiters cleaned up");

  windows.stop();
  clients.forEach((client) => client.close());
  // server.close() waits for every open connection, so an open Terminal kept the server running.
  cleanupPTYBridge();

  server.close(() => {
    logger.info("Server closed");
    process.exit(0);
  });
  // Everything is saved by now. A page that does not answer must not hold the server.
  setTimeout(() => {
    logger.warn("A page did not close its connection in time. The server ends without it.");
    process.exit(0);
  }, LAST_CALL_MS).unref();
});

export default server;
