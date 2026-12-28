/**
 * PTY Bridge Server
 * WebSocket server that spawns shells in PTYs for runspaces
 * Bridges terminal I/O between frontend and runspace shells
 * Supports multi-project runspace isolation
 */

import { WebSocketServer, WebSocket } from "ws";
import * as http from "http";
import * as crypto from "crypto";
import * as path from "path";
import { readFileSync, realpathSync, statSync } from "fs";
import type { RunspaceManager } from "../core/runspace-manager";
import type { Runspace } from "../core/runspace";
import { WSLBackend } from "../core/backends/wsl-backend";
import { consumeWSAuthToken } from "./routes/features";
import { authorize, isAllowedOrigin } from "./auth/ui-auth";
import { getLogger } from "../utils/logger";

const logger = getLogger('pty-bridge');

/** node-pty's IDisposable: what onData/onExit return. */
interface Disposable { dispose(): void }

interface PtyHandle {
  pty: {
    onData: (cb: (data: string) => void) => Disposable;
    onExit: (cb: (info: { exitCode: number; signal?: number }) => void) => Disposable;
    write: (data: string) => void;
    resize: (cols: number, rows: number) => void;
    kill: () => void;
    pid?: number;
    /** The name of the program in front. */
    process?: string;
  };
}

interface TerminalSession {
  /** What the backend keeps this session's PTY under. */
  runspaceId: string;
  /** The project's folder as the project names it, where the PTY was started. */
  folder: string;
  /** The same without links, as it was at the start. A session never leaves it. */
  place: string;
  /** Which folder that was on the disk. Null when nobody could tell. */
  disk: string | null;
  sessionId: string;
  ws: WebSocket | null;
  pty: PtyHandle;
  /** This session's onData/onExit registrations on a PTY other sessions may share. */
  ptyListeners: Disposable[];
  commandBuffer: string;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  scrollbackBuffer: string[];
  scrollbackSize: number;
  /** The client has not said "ready" yet: what comes meanwhile is part of the text it gets then. */
  textPending: boolean;
  /** A command ran when the client left. */
  ranAtClose: boolean;
  authToken: string;
}

// How long to keep a PTY alive after the last window of the dashboard has gone (5 minutes)
// Overridable for tests only (FORGE_TERMINAL_KEEPALIVE_MS); 5 minutes otherwise.
const SESSION_KEEPALIVE_MS = Number(process.env.FORGE_TERMINAL_KEEPALIVE_MS) || 5 * 60 * 1000;
// Max scrollback buffer size in bytes (~100KB)
const MAX_SCROLLBACK_SIZE = 100 * 1024;

const sessions = new Map<string, TerminalSession>();
const wslBackend = new WSLBackend();

// Security: Token-based authentication
const authTokens = new Map<string, { sessionId: string; createdAt: number }>();
const TOKEN_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes

// Security: Dangerous command patterns to block
const DANGEROUS_COMMANDS = [
  /rm\s+-rf\s+\//,  // rm -rf /
  /dd\s+if=/,  // dd commands
  /:\(\)\{:\|:&\};:/,  // Fork bombs
  /mkfs\./,  // Filesystem formatting
  />\s*\/dev\/sd[a-z]/,  // Direct disk writes
  /chmod\s+-R\s+777\s+\//,  // Recursive 777 on root
  /wget.*\|\s*bash/,  // Pipe to bash
  /curl.*\|\s*bash/,  // Pipe to bash
  /nc.*-e\s+\/bin\/(ba)?sh/,  // Netcat reverse shells
];

/**
 * Whether a program runs in front of the shell. On Linux by the terminal's process group, because a
 * script has the shell's own name; elsewhere by the name. Windows does not tell, so it says no.
 */
function commandRuns({ pty }: PtyHandle): boolean {
  if (process.platform === "linux" && pty.pid) {
    try {
      const stat = readFileSync(`/proc/${pty.pid}/stat`, "utf-8");
      const inFront = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[5]);
      return inFront > 0 && inFront !== pty.pid;
    } catch {
      return false; // the shell has ended
    }
  }
  if (process.platform === "win32" || !pty.process) return false;
  const name = (program: string) => path.basename(program).replace(/^-/, "");
  return name(pty.process) !== name(process.env.SHELL || "/bin/bash");
}

/** A folder without links. A link can lead to another folder tomorrow, and two names can mean one folder. */
function placeOf(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder; // it is gone; the shell will not start
  }
}

/** Which folder this is on the disk: another one can stand at the same path after a move or a new clone. */
function diskOf(place: string): string | null {
  try {
    const { dev, ino } = statSync(place, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return null; // nothing stands there
  }
}

/** What became of the command that ran when the last client of this shell left. Told once. */
function whatWentOn(same: TerminalSession[]): "running" | "ended" | undefined {
  const left = same.length > 0 && same.every((s) => !s.ws) && same.some((s) => s.ranAtClose);
  for (const session of same) session.ranAtClose = false;
  if (!left) return undefined;
  return commandRuns(same[0].pty) ? "running" : "ended";
}

/**
 * Generate secure authentication token
 */
function generateAuthToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * Generate secure session ID
 */
function generateSessionId(): string {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * Validate origin header — exact match only (no prefix matching)
 */
function validateOrigin(origin: string | undefined): boolean {
  if (origin === undefined) {
    // Allow requests without origin header (same-origin or native clients)
    return true;
  }

  // The one shared allowlist (ui-auth.ts); exact match, no prefixes or wildcards
  return isAllowedOrigin(origin);
}

/**
 * Normalize command string for security checking.
 * Strips control characters, collapses whitespace, and decodes
 * common evasion techniques before pattern matching.
 */
function normalizeCommand(command: string): string {
  // Strip control characters (tabs, backspace, etc.) except \r and \n
  // Using char code checks to avoid no-control-regex lint rule
  let cleaned = "";
  for (const ch of command) {
    const code = ch.charCodeAt(0);
    if ((code >= 0 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) {
      cleaned += " ";
    } else {
      cleaned += ch;
    }
  }
  // Collapse multiple whitespace into single space
  return cleaned.replace(/\s+/g, " ").trim();
}

/**
 * Check if command contains dangerous patterns.
 * Normalizes the input to defeat whitespace/control-char evasion.
 */
function isDangerousCommand(command: string): boolean {
  const normalized = normalizeCommand(command);
  return DANGEROUS_COMMANDS.some(pattern => pattern.test(normalized));
}

/**
 * Initialize PTY bridge server with runspace support
 */
export function createPTYBridge(
  server: http.Server,
  runspaceManager: RunspaceManager,
  /** When a window of the dashboard was open last, on whatever page: now, while one is. */
  lastWindow: () => number = () => 0,
) {
  // Security: Periodic cleanup of expired tokens
  const tokenCleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [token, data] of authTokens.entries()) {
      if (now - data.createdAt > TOKEN_EXPIRY_MS) {
        authTokens.delete(token);
      }
    }
  }, 60000); // Run every minute

  // Create WebSocket server without auto-attach
  const wss = new WebSocketServer({ noServer: true });

  // Handle upgrade manually for /terminal path
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url!, `http://${request.headers.host}`);

    if (url.pathname === "/terminal") {
      // The upgrade itself needs the per-install secret (session cookie or
      // header) and an allow-listed or absent Origin, BEFORE any PTY exists.
      // A WebSocket token alone is not enough. GHSA-rc7c-r55p-923j.
      const decision = authorize(request);
      if (!decision.ok) {
        logger.warn(`[PTY Bridge] Rejected /terminal upgrade: ${decision.reason}`);
        socket.write(`HTTP/1.1 ${decision.status} ${decision.status === 401 ? "Unauthorized" : "Forbidden"}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    }
  });

  wss.on("error", (error) => {
    logger.error("[PTY Bridge] WebSocket server error:", error);
  });

  /**
   * Forget a session: cancel its timer, drop it from the map, and remove its
   * listeners from the PTY. Sessions can share one PTY, so a session's
   * listeners (and the scrollback their closures hold) would otherwise live as
   * long as the shared PTY (DIRECTIVE-NXTG-20261014-15, forge-pm F2).
   */
  function releaseSession(session: TerminalSession) {
    if (session.cleanupTimer) {
      clearTimeout(session.cleanupTimer);
      session.cleanupTimer = null;
    }
    if (sessions.get(session.sessionId) === session) sessions.delete(session.sessionId);
    session.ws = null; // so the end of its connection starts no timer
    for (const listener of session.ptyListeners.splice(0)) listener.dispose();
  }

  /** The backend forgets this shell, and only this one: the project can have a newer one by now. */
  function removeShell(session: TerminalSession) {
    if (wslBackend.getSession(session.runspaceId) === session.pty) wslBackend.removeSession(session.runspaceId);
  }

  /**
   * Wire a WebSocket to a session: message forwarding, close/error handling.
   * Does NOT register PTY onData/onExit — those are registered once at session creation
   * and read from session.ws which gets swapped on reattach.
   */
  function wireWebSocket(ws: WebSocket, session: TerminalSession) {
    const sendText = () => {
      if (!session.textPending || session.ws !== ws) return;
      session.textPending = false;
      // "replay": the answers that a terminal gives to old text must not reach the shell again.
      ws.send(JSON.stringify({ type: "output", data: session.scrollbackBuffer.join(""), replay: true }));
    };

    // Forward WebSocket messages to PTY
    ws.on("message", (message: Buffer) => {
      try {
        const data = JSON.parse(message.toString());
        switch (data.type) {
          case "input": {
            sendText(); // a client that never says "ready" still gets the text
            const input: string = data.data;
            session.commandBuffer += input;

            // On carriage return / newline, check accumulated command buffer
            if (input.includes("\r") || input.includes("\n")) {
              if (isDangerousCommand(session.commandBuffer)) {
                logger.error(`[PTY Bridge] Blocked dangerous command via input path: ${normalizeCommand(session.commandBuffer)}`);
                const errorMsg = "\r\n\x1b[31m[SECURITY] Dangerous command blocked\x1b[0m\r\n";
                if (session.ws && session.ws.readyState === WebSocket.OPEN) {
                  session.ws.send(JSON.stringify({ type: "output", data: errorMsg }));
                }
                session.commandBuffer = "";
                break;
              }
              session.commandBuffer = "";
            }

            session.pty.pty.write(input);
            break;
          }
          case "resize":
            session.pty.pty.resize(data.cols, data.rows);
            break;
          case "execute":
            executeCommand(session.pty, session, data.command);
            break;
          case "ready":
            // Client signals its message handler is attached — safe to send scrollback
            sendText();
            break;
        }
      } catch (error) {
        logger.error("[PTY Bridge] Error handling message:", error);
      }
    });

    // On close: only act if this ws is still the active one for the session.
    // If session.ws has already been swapped to a new ws (reattach), this is a no-op.
    ws.on("close", () => {
      if (session.ws !== ws) {
        logger.info(`[PTY Bridge] Stale WebSocket closed for session ${session.sessionId}, ignoring`);
        return;
      }
      logger.info(`[PTY Bridge] WebSocket closed for session ${session.sessionId}, keeping PTY alive`);
      session.ws = null;

      // Who switches to another project comes back to the shell with its text and its running command. So it
      // stays while a window of the dashboard is open, and its time begins when the last one has gone.
      session.ranAtClose = commandRuns(session.pty);
      const left = Date.now();
      const check = () => {
        // The sessions of one project share one PTY. Killing it here
        // would end every other tab's live terminal 5 minutes after a reload
        // (DIRECTIVE-NXTG-20261014-15 review). Kill only the last user's PTY.
        const shared = [...sessions.values()].some((s) => s !== session && s.pty === session.pty);
        const rest = Math.max(left, shared ? 0 : lastWindow()) + SESSION_KEEPALIVE_MS - Date.now();
        if (rest > 0) {
          session.cleanupTimer = setTimeout(check, Math.min(rest, SESSION_KEEPALIVE_MS / 5));
          return;
        }
        logger.info(`[PTY Bridge] Session ${session.sessionId} timed out, cleaning up`);
        releaseSession(session);
        if (!shared) {
          session.pty.pty.kill();
          removeShell(session);
        }
      };
      check();
    });

    // ws always emits "close" after "error", and the close handler starts the
    // keepalive timer. Clearing session.ws here made that close look stale, so
    // no timer was set and the session (and a shared PTY) lived forever
    // (DIRECTIVE-NXTG-20261014-15, forge-pm F3).
    ws.on("error", (error) => {
      logger.error(`[PTY Bridge] WebSocket error for session ${session.sessionId}:`, error);
    });
  }

  /**
   * Append data to session scrollback buffer (capped at MAX_SCROLLBACK_SIZE).
   */
  function appendScrollback(session: TerminalSession, data: string) {
    session.scrollbackBuffer.push(data);
    session.scrollbackSize += data.length;
    // Trim from front if over limit
    while (session.scrollbackSize > MAX_SCROLLBACK_SIZE && session.scrollbackBuffer.length > 1) {
      const removed = session.scrollbackBuffer.shift()!;
      session.scrollbackSize -= removed.length;
    }
  }

  wss.on("connection", async (ws: WebSocket, request: http.IncomingMessage) => {
    logger.info("[PTY Bridge] New terminal connection");

    try {
      // Security: Validate origin
      const origin = request.headers.origin;
      if (!validateOrigin(origin)) {
        logger.error(`[PTY Bridge] Blocked connection from unauthorized origin: ${origin}`);
        ws.send(JSON.stringify({ type: "error", data: "Unauthorized origin" }));
        ws.close();
        return;
      }

      const url = new URL(request.url!, `http://${request.headers.host}`);
      const runspaceId = url.searchParams.get("runspace");
      const requestedSessionId = url.searchParams.get("sessionId");
      const authToken = url.searchParams.get("token");

      // The project that the shell is for: the one the page shows, else the open one. A session belongs to
      // its folder. A known session id together with another project gets that project's shell, never the
      // old one: a command would run in the wrong project (NEXUS: GoPMO 1.18.7.7.33).
      let runspace: Runspace | null = (runspaceId
        ? runspaceManager.getRunspace(runspaceId)
        : runspaceManager.getActiveRunspace()) ?? null;
      let folder: string | null = runspaceId && !runspace ? null : runspace?.path ?? process.cwd();
      // A folder that is in no list has no id, so the page names it. It is only compared: no request
      // starts a shell in a folder that is not a project here.
      const shown = runspaceId ? null : url.searchParams.get("folder");
      if (shown && folder && folder !== shown && placeOf(folder) !== placeOf(shown)) {
        runspace = null;
        folder = placeOf(process.cwd()) === placeOf(shown) ? process.cwd() : null;
      }
      // A project is the folder that was added. Its running shell stays its own when a link moves.
      const place = folder === null ? null : runspace?.realPath ?? placeOf(folder);
      const disk = place === null ? null : diskOf(place);
      // While nothing stands at the path, a running shell is still the project's.
      const isOfProject = (s: TerminalSession) =>
        s.place === place && (s.disk === disk || s.disk === null || disk === null);
      const known = requestedSessionId ? sessions.get(requestedSessionId) : undefined;
      const existingSession = known && isOfProject(known) ? known : undefined;

      // Security: which token a connection needs depends on whether its
      // session exists (DIRECTIVE-NXTG-20261014-15). The upgrade itself already
      // required the per-install secret (authorize() above).
      // - An existing session takes its own reattach token, or a fresh
      //   bootstrap token from POST /api/ws-token: both are issued only to a
      //   client holding the install secret.
      //   Trust boundary: a fresh bootstrap token can therefore reattach to,
      //   and take over, any existing session id. That is by design (forge-pm
      //   ruling on the -15 review, item 1): getting a bootstrap token takes
      //   the install secret, and the install secret is full trust (the
      //   v3.4.1 model). Do not treat the session id as a secret.
      // - A new session takes a bootstrap token (checked below).
      // A bootstrap token opens one terminal connection, then it is spent.
      // The reattach check used to run first for ANY sessionId + token, so a
      // first visit (client-generated sessionId + bootstrap token) was always
      // rejected as "Invalid or expired auth token".
      if (existingSession) {
        const tokenData = authToken ? authTokens.get(authToken) : undefined;
        const reattachTokenOk =
          tokenData !== undefined &&
          tokenData.sessionId === requestedSessionId &&
          Date.now() - tokenData.createdAt <= TOKEN_EXPIRY_MS;
        if (tokenData && tokenData.sessionId !== requestedSessionId) {
          logger.error(`[PTY Bridge] Token/session mismatch`);
          ws.send(JSON.stringify({ type: "error", data: "Token does not match session" }));
          ws.close();
          return;
        }
        if (!reattachTokenOk && !consumeWSAuthToken(authToken ?? undefined)) {
          if (tokenData) authTokens.delete(authToken!);
          logger.error(`[PTY Bridge] Reattach rejected: missing, invalid or expired token`);
          ws.send(JSON.stringify({ type: "error", data: "Invalid or expired token" }));
          ws.close();
          return;
        }
      }

      // --- REATTACH to existing session ---
      if (requestedSessionId) {
        if (existingSession) {
          logger.info(`[PTY Bridge] Reattaching to session: ${requestedSessionId}`);

          const wentOn = whatWentOn([existingSession]); // before the new connection takes its place

          // Cancel cleanup timer
          if (existingSession.cleanupTimer) {
            clearTimeout(existingSession.cleanupTimer);
            existingSession.cleanupTimer = null;
          }

          // Swap WebSocket — old ws close handler will see session.ws !== ws and no-op
          const oldWs = existingSession.ws;
          existingSession.ws = ws;

          // Close old WebSocket after swapping (its close handler is now a no-op)
          if (oldWs && oldWs.readyState === WebSocket.OPEN) {
            oldWs.close();
          }

          // Send session info with existing auth token
          ws.send(JSON.stringify({
            type: "session",
            sessionId: requestedSessionId,
            token: existingSession.authToken,
            restored: true,
            folder,
            wentOn,
          }));

          // The scrollback is sent when the client sends its "ready" message
          existingSession.textPending = existingSession.scrollbackBuffer.length > 0;

          // Wire new WebSocket (message forwarding + close/error handlers)
          wireWebSocket(ws, existingSession);

          return;
        } else {
          logger.info(`[PTY Bridge] Session ${requestedSessionId} ${known ? "is of another project" : "not found"}, creating new`);
        }
      }

      // --- NEW session ---
      // Security: Require a valid auth token to create new PTY sessions
      if (!authToken || !consumeWSAuthToken(authToken)) {
        logger.error("[PTY Bridge] New session rejected: missing or invalid auth token");
        ws.send(JSON.stringify({ type: "error", data: "Authentication required. Obtain a token via POST /api/ws-token" }));
        ws.close();
        return;
      }

      if (folder === null || place === null) {
        const reason = runspaceId ? `Runspace not found: ${runspaceId}` : `This project is not open any more: ${shown}`;
        logger.error(`[PTY Bridge] ${reason}`);
        ws.send(JSON.stringify({ type: "error", data: reason }));
        ws.close();
        return;
      }

      // The project's shell, when it still runs, with its text. By folder: the folder that forge-ui was
      // started in has a shell before it is in the list of projects.
      const same = [...sessions.values()].filter(isOfProject);
      if (same.length === 0 && placeOf(folder) !== place) {
        // The same words as when it is opened (RunspaceManager.checkFolder).
        const reason = `The path of "${runspace?.displayName}" leads to another folder now: ${placeOf(folder)}. Delete it from the list and add it again.`;
        logger.error(`[PTY Bridge] ${reason}`);
        ws.send(JSON.stringify({ type: "error", data: reason }));
        ws.close();
        return;
      }
      const open = same.sort((p, q) => q.scrollbackSize - p.scrollbackSize)[0];
      const wentOn = whatWentOn(same);

      let ptySession: PtyHandle;

      if (open) {
        ptySession = open.pty;
      } else if (runspace) {
        logger.info(`[PTY Bridge] Attaching PTY to runspace: ${runspace.displayName} (${runspace.id})`);
        // A shell that the backend still has under this id is of another folder, else it was found above.
        wslBackend.forget(runspace.id);
        ptySession = await wslBackend.attachPTY(runspace);
      } else {
        logger.info("[PTY Bridge] No active runspace, creating default PTY session");
        // The same as above: one that is still kept stands in the folder that was here before.
        wslBackend.forget("default");
        ptySession = await wslBackend.createDefaultPTY();
      }

      // A server-generated session id is cryptographically random. A client-
      // supplied one is not: the browser makes it with Math.random
      // (useSessionPersistence.ts). It is not a secret; access is gated by the
      // install secret on the upgrade plus the tokens checked above.
      const sessionId = (!known && requestedSessionId) || generateSessionId();

      // Security: Generate auth token for this session
      const newAuthToken = generateAuthToken();
      authTokens.set(newAuthToken, { sessionId, createdAt: Date.now() });

      const session: TerminalSession = {
        runspaceId: open?.runspaceId ?? runspace?.id ?? "default",
        folder,
        place,
        disk: open ? open.disk : disk, // a shell stays in its folder, whatever stands at the path now
        sessionId,
        ws,
        pty: ptySession,
        commandBuffer: "",
        cleanupTimer: null,
        scrollbackBuffer: [...(open?.scrollbackBuffer ?? [])],
        scrollbackSize: open?.scrollbackSize ?? 0,
        textPending: (open?.scrollbackSize ?? 0) > 0,
        ranAtClose: false,
        authToken: newAuthToken,
        ptyListeners: [],
      };
      sessions.set(sessionId, session);

      // Send session info with auth token
      ws.send(JSON.stringify({ type: "session", sessionId, token: newAuthToken, restored: false, hasText: session.textPending, folder, wentOn }));

      // PTY output → active WebSocket (registered ONCE, reads session.ws on each call)
      session.ptyListeners.push(ptySession.pty.onData((data: string) => {
        // Always buffer for scrollback replay
        appendScrollback(session, data);

        const currentWs = session.ws;
        if (currentWs && currentWs.readyState === WebSocket.OPEN && !session.textPending) {
          const enrichedData = interceptOutput(data, currentWs);
          currentWs.send(JSON.stringify({ type: "output", data: enrichedData }));
        }
      }));

      // PTY exit → cleanup
      session.ptyListeners.push(ptySession.pty.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
        logger.info(`[PTY Bridge] PTY exited: code=${exitCode}, signal=${signal ?? 'none'}`);
        const currentWs = session.ws;
        if (currentWs && currentWs.readyState === WebSocket.OPEN) {
          currentWs.send(JSON.stringify({
            type: "output",
            data: `\r\n[Process exited with code ${exitCode}]\r\n`,
          }));
          currentWs.close();
        }
        releaseSession(session);
        // Also the shell of a folder that is no project yet: it stayed, and the next one was dead at once.
        removeShell(session);
      }));

      // Wire WebSocket (message forwarding + close/error handlers)
      wireWebSocket(ws, session);

    } catch (error) {
      logger.error("[PTY Bridge] Fatal error in connection handler:", error);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    }
  });

  logger.info("[PTY Bridge] WebSocket server initialized on /terminal");
  return wss;
}

/**
 * Intercept output for enhanced UI features
 */
function interceptOutput(data: string, ws: WebSocket): string {
  // Check for diff markers (Claude Code uses specific XML tags)
  if (data.includes("<thinking>") || data.includes("</thinking>")) {
    // Extract thinking content
    const thinkingMatch = data.match(/<thinking>(.*?)<\/thinking>/s);
    if (thinkingMatch) {
      ws.send(
        JSON.stringify({
          type: "context",
          data: {
            currentThought: thinkingMatch[1].trim(),
            files: [],
            totalTokens: 0,
            maxTokens: 200000,
          },
        }),
      );
    }
  }

  // Check for file operations (for context tracking)
  if (data.includes("Reading:") || data.includes("Analyzing:")) {
    const fileMatch = data.match(/(Reading|Analyzing):\s+(.+)/);
    if (fileMatch) {
      ws.send(
        JSON.stringify({
          type: "context",
          data: {
            files: [
              {
                path: fileMatch[2].trim(),
                tokens: 0,
                status:
                  fileMatch[1].toLowerCase() === "reading"
                    ? "reading"
                    : "analyzing",
                lastAccessed: new Date(),
              },
            ],
            totalTokens: 0,
            maxTokens: 200000,
            currentThought: "",
          },
        }),
      );
    }
  }

  // Diff output in the stream is left as terminal output. A PTY chunk cannot carry the old and
  // new file contents a "diff" event promises, so none is sent.

  // Check for cost/token info
  const tokenMatch = data.match(/Tokens:\s+(\d+)/);
  if (tokenMatch) {
    const tokens = parseInt(tokenMatch[1]);
    const cost = tokens * 0.000003; // Approximate Claude cost

    ws.send(
      JSON.stringify({
        type: "cost",
        tokens,
        cost,
      }),
    );
  }

  return data;
}

/**
 * Execute command and track for safety
 */
function executeCommand(
  ptySession: { pty: { write: (data: string) => void } },
  session: TerminalSession,
  command: string,
) {
  logger.info(`[PTY Bridge] Executing command: ${command}`);

  // Security: Check for dangerous commands
  if (isDangerousCommand(command)) {
    logger.error(`[PTY Bridge] Blocked dangerous command: ${command}`);
    const errorMsg = "\r\n\x1b[31m[SECURITY] Dangerous command blocked\x1b[0m\r\n";
    if (session.ws && session.ws.readyState === WebSocket.OPEN) {
      session.ws.send(JSON.stringify({ type: "output", data: errorMsg }));
    }
    return;
  }

  // Write command to PTY
  ptySession.pty.write(command + "\r");
  session.commandBuffer = "";
}

/**
 * Cleanup all sessions
 */
export function cleanupPTYBridge() {
  logger.info("[PTY Bridge] Cleaning up sessions...");
  sessions.forEach((session) => {
    // Cancel cleanup timers
    if (session.cleanupTimer) {
      clearTimeout(session.cleanupTimer);
    }
    // Kill PTY
    try {
      session.pty.pty.kill();
    } catch {
      // PTY may already be dead
    }
    // Close WebSocket
    if (session.ws && session.ws.readyState === WebSocket.OPEN) {
      session.ws.close();
    }
    for (const listener of session.ptyListeners.splice(0)) listener.dispose();
    // Remove runspace session from backend
    wslBackend.removeSession(session.runspaceId);
  });
  sessions.clear();
  authTokens.clear();
}

// Exported for unit testing
export { validateOrigin, isDangerousCommand, normalizeCommand };
