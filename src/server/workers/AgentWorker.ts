/**
 * Agent Worker - Individual worker process wrapper
 * Manages lifecycle and communication with a single worker
 */

import { ChildProcess, fork, spawn } from "child_process";
import { EventEmitter } from "events";
import * as path from "path";
import * as fs from "fs/promises";
import { fileURLToPath } from "node:url";
import { ensureDirInside, relInside } from "../../services/contained-fs";
import {
  WorkerStatus,
  WorkerInfo,
  WorkerMetrics,
  AgentTask,
  TaskResult,
  AgentContext,
  ResourceLimits,
  IPCMessage,
  HealthStatus,
  DEFAULT_RESOURCE_LIMITS,
  ENV_WHITELIST,
  BLOCKED_COMMANDS,
} from "./types";
import type { SpawnConfig } from "../../adapters/backend";
import { getLogger } from "../../utils/logger";

const logger = getLogger('agent-worker');
const workerDir = path.dirname(fileURLToPath(import.meta.url));

export class AgentWorker extends EventEmitter {
  readonly id: string;
  private process: ChildProcess | null = null;
  /**
   * Processes this worker stopped on purpose (terminate, restart). Their exit is
   * not a crash, so it must not feed the pool's crash-loop count
   * (DIRECTIVE-NXTG-20261014-15, forge-pm F1).
   */
  private plannedExits = new WeakSet<ChildProcess>();
  /**
   * Processes that have reported ready. One that ends before that never started, so spawn()
   * rejects and the caller deals with it; "crashed" is for a worker that was running (#130).
   */
  private readyProcesses = new WeakSet<ChildProcess>();
  /**
   * Set by terminate(), for good. A spawn or restart that is between processes at that moment
   * must not start one afterwards.
   */
  private terminated = false;
  private _status: WorkerStatus = "idle";
  private _currentTask: AgentTask | null = null;
  private _metrics: WorkerMetrics;
  private context: AgentContext;
  private spawnConfig?: SpawnConfig;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private taskTimeout: NodeJS.Timeout | null = null;
  private startedAt: Date;
  private lastActivity: Date;
  private jsonLinesBuffer: string = "";
  private pendingResponses: Map<
    string,
    { resolve: Function; reject: Function; timeout: NodeJS.Timeout }
  > = new Map();

  constructor(
    id: string,
    resourceLimits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    spawnConfig?: SpawnConfig,
  ) {
    super();
    this.id = id;
    this.spawnConfig = spawnConfig;
    this.startedAt = new Date();
    this.lastActivity = new Date();

    this._metrics = {
      cpuPercent: 0,
      memoryMB: 0,
      tasksCompleted: 0,
      tasksFailed: 0,
      avgTaskDuration: 0,
      uptime: 0,
      lastHeartbeat: new Date(),
    };

    this.context = {
      workerId: id,
      workingDirectory: path.join(
        process.cwd(),
        ".claude",
        "agent-workers",
        id,
      ),
      environmentVariables: this.filterEnvironment(process.env),
      resourceLimits,
    };
  }

  get status(): WorkerStatus {
    return this._status;
  }

  get pid(): number {
    return this.process?.pid || 0;
  }

  get currentTask(): AgentTask | null {
    return this._currentTask;
  }

  get metrics(): WorkerMetrics {
    return {
      ...this._metrics,
      uptime: Date.now() - this.startedAt.getTime(),
    };
  }

  /**
   * Get worker info summary
   */
  getInfo(): WorkerInfo {
    return {
      id: this.id,
      pid: this.pid,
      status: this._status,
      currentTask: this._currentTask || undefined,
      metrics: this.metrics,
      startedAt: this.startedAt,
      lastActivity: this.lastActivity,
    };
  }

  /**
   * Spawn worker process.
   *
   * When a SpawnConfig is provided:
   *  - mode "fork"  → Node IPC (original behavior)
   *  - mode "spawn" → child_process.spawn with JSON lines over stdin/stdout
   *
   * Without a SpawnConfig the original fork behavior is preserved.
   */
  async spawn(): Promise<void> {
    if (this.process) {
      throw new Error(`Worker ${this.id} already spawned`);
    }
    this.assertNotTerminated();

    this._status = "starting";
    this.emit("status", this._status);

    // Create the working directory inside the project only: a symlinked .claude or
    // .claude/agent-workers is refused, not followed (GHSA-c6cm-5wpm-gx44). The pool catches
    // the error and the server keeps running.
    await ensureDirInside(process.cwd(), relInside(process.cwd(), this.context.workingDirectory));
    this.assertNotTerminated();

    const workerEnv = {
      ...this.context.environmentVariables,
      WORKER_ID: this.id,
      WORKER_DIR: this.context.workingDirectory,
      ...(this.spawnConfig?.env || {}),
    };

    if (this.spawnConfig?.mode === "spawn") {
      // External CLI backend (codex, gemini, etc.)
      this.process = spawn(this.spawnConfig.command, this.spawnConfig.args, {
        cwd: this.context.workingDirectory,
        env: { ...process.env, ...workerEnv },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } else {
      // Fork mode — either from SpawnConfig or original default behavior
      const scriptCommand = this.spawnConfig?.command;
      const workerScript = scriptCommand || path.join(workerDir, "worker-process.js");

      const scriptExists = await fs
        .access(workerScript)
        .then(() => true)
        .catch(() => false);
      this.assertNotTerminated();

      if (scriptExists) {
        this.process = fork(workerScript, this.spawnConfig?.args || [], {
          cwd: this.context.workingDirectory,
          env: workerEnv,
          stdio: ["pipe", "pipe", "pipe", "ipc"],
        });
      } else {
        // Development mode - use tsx
        const tsScript = scriptCommand
          ? scriptCommand.replace(/\.js$/, ".ts")
          : path.join(workerDir, "worker-process.ts");
        this.process = fork(tsScript, this.spawnConfig?.args || [], {
          cwd: this.context.workingDirectory,
          env: workerEnv,
          execArgv: ["--import", import.meta.resolve("tsx")],
          stdio: ["pipe", "pipe", "pipe", "ipc"],
        });
      }
    }

    // Set up event handlers
    this.setupProcessHandlers();

    // Wait for ready signal
    const proc = this.process;
    try {
      await this.waitForReady(proc);
    } catch (error) {
      // Do not leave a worker nobody tracks: stop it if it is still alive.
      this.plannedExits.add(proc);
      proc.kill("SIGKILL");
      this.process = null;
      this._status = "error";
      this.emit("status", this._status);
      throw error;
    }
    this.readyProcesses.add(proc);

    this._status = "idle";
    this.emit("status", this._status);
    this.startHeartbeat();
  }

  /**
   * Terminate the worker for good: it cannot be spawned or restarted afterwards.
   */
  async terminate(): Promise<void> {
    this.terminated = true;
    await this.stopProcess();
  }

  private assertNotTerminated(): void {
    if (this.terminated) throw new Error(`Worker ${this.id} was terminated`);
  }

  /** Stop the current process, if any. */
  private async stopProcess(): Promise<void> {
    this._status = "stopping";
    this.emit("status", this._status);

    this.stopHeartbeat();
    this.clearTaskTimeout();

    const proc = this.process;
    if (proc) {
      this.plannedExits.add(proc);
      // Send graceful shutdown signal
      this.sendMessage({
        type: "control",
        id: "shutdown",
        timestamp: Date.now(),
        payload: "shutdown",
      });

      // Wait for graceful exit or force kill
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          proc.kill("SIGKILL");
          resolve();
        }, 5000);

        proc.once("exit", () => {
          clearTimeout(timeout);
          resolve();
        });
      });

      this.process = null;
    }

    this._status = "idle";
  }

  /**
   * Restart worker process
   */
  async restart(): Promise<void> {
    await this.stopProcess();
    await this.spawn();
  }

  /**
   * Execute task
   */
  async execute(task: AgentTask): Promise<TaskResult> {
    if (this._status !== "idle") {
      throw new Error(
        `Worker ${this.id} is not idle (status: ${this._status})`,
      );
    }

    // Validate command
    if (this.isBlockedCommand(task.command)) {
      return {
        taskId: task.id,
        success: false,
        exitCode: 1,
        stdout: "",
        stderr: "Command blocked by security policy",
        duration: 0,
        error: "BLOCKED_COMMAND",
      };
    }

    this._currentTask = task;
    this._status = "busy";
    this.lastActivity = new Date();
    this.emit("status", this._status);
    this.emit("task.started", task);

    const startTime = Date.now();

    try {
      // Set task timeout
      const timeout = task.timeout || this.context.resourceLimits.timeoutMs;
      this.setTaskTimeout(task.id, timeout);

      // Send task to worker
      const result = await this.sendTaskAndWait(task);

      this.clearTaskTimeout();

      const duration = Date.now() - startTime;

      // Update metrics
      if (result.success) {
        this._metrics.tasksCompleted++;
        this._metrics.avgTaskDuration =
          (this._metrics.avgTaskDuration * (this._metrics.tasksCompleted - 1) +
            duration) /
          this._metrics.tasksCompleted;
      } else {
        this._metrics.tasksFailed++;
      }

      this._currentTask = null;
      this._status = "idle";
      this.emit("status", this._status);
      this.emit("task.completed", { taskId: task.id, result });

      return { ...result, duration };
    } catch (error) {
      this.clearTaskTimeout();
      this._metrics.tasksFailed++;

      const duration = Date.now() - startTime;
      const result: TaskResult = {
        taskId: task.id,
        success: false,
        exitCode: 1,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        duration,
        error: "EXECUTION_ERROR",
      };

      this._currentTask = null;
      this._status = "error";
      this.emit("status", this._status);
      this.emit("task.failed", { taskId: task.id, error: result.error });

      return result;
    }
  }

  /**
   * Abort current task
   */
  async abort(): Promise<void> {
    if (!this._currentTask) return;

    this.sendMessage({
      type: "control",
      id: `abort-${this._currentTask.id}`,
      timestamp: Date.now(),
      payload: { action: "abort", taskId: this._currentTask.id },
    });

    // Cancel any pending response
    const pending = this.pendingResponses.get(this._currentTask.id);
    if (pending) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Task aborted"));
      this.pendingResponses.delete(this._currentTask.id);
    }

    this._currentTask = null;
    this._status = "idle";
    this.emit("status", this._status);
  }

  /**
   * Check worker health
   */
  async checkHealth(): Promise<HealthStatus> {
    const issues: string[] = [];

    if (!this.process || this.process.exitCode !== null) {
      issues.push("Process not running");
    }

    const timeSinceHeartbeat =
      Date.now() - this._metrics.lastHeartbeat.getTime();
    if (timeSinceHeartbeat > 60000) {
      issues.push(`No heartbeat for ${Math.round(timeSinceHeartbeat / 1000)}s`);
    }

    if (this._metrics.memoryMB > this.context.resourceLimits.memoryMB) {
      issues.push(
        `Memory usage ${this._metrics.memoryMB}MB exceeds limit ${this.context.resourceLimits.memoryMB}MB`,
      );
    }

    return {
      healthy: issues.length === 0,
      lastCheck: new Date(),
      issues,
      metrics: {
        cpuPercent: this._metrics.cpuPercent,
        memoryMB: this._metrics.memoryMB,
        responseTimeMs: timeSinceHeartbeat,
      },
    };
  }

  // Private methods

  private setupProcessHandlers(): void {
    if (!this.process) return;

    const useJsonLines =
      this.spawnConfig?.communicationProtocol === "jsonlines";

    if (useJsonLines) {
      // JSON lines transport: messages arrive as newline-delimited JSON on stdout
      this.setupJsonLinesHandlers();
    } else {
      // Node IPC transport (default for fork mode)
      this.process.on("message", (msg: IPCMessage) => {
        this.handleMessage(msg);
      });

      // Capture stdout/stderr as plain output
      this.process.stdout?.on("data", (data) => {
        this.emit("stdout", data.toString());
      });
    }

    const proc = this.process;
    this.process.on("exit", (code, signal) => {
      logger.info(`Worker ${this.id} exited: code=${code}, signal=${signal}`);
      if (this.plannedExits.has(proc) || !this.readyProcesses.has(proc)) return;
      this._status = "crashed";
      this.emit("status", this._status);
      this.emit("crashed", { code, signal });
    });

    this.process.on("error", (error) => {
      logger.error(`Worker ${this.id} error:`, error);
      this._status = "error";
      this.emit("status", this._status);
      this.emit("error", error);
    });

    // A write to a worker that has gone away (shutdown or restart after a
    // crash) fails with EPIPE on stdin. Without a listener that is an uncaught
    // exception in the API server; the exit handler already reports the exit.
    this.process.stdin?.on("error", (error) => {
      logger.warn(`Worker ${this.id} stdin error: ${error.message}`);
    });

    this.process.stderr?.on("data", (data) => {
      this.emit("stderr", data.toString());
    });
  }

  /**
   * Set up JSON lines transport for spawn-mode workers.
   * Buffers stdout data and parses newline-delimited JSON messages.
   */
  private setupJsonLinesHandlers(): void {
    if (!this.process?.stdout) return;

    this.process.stdout.on("data", (chunk: Buffer) => {
      this.jsonLinesBuffer += chunk.toString();
      const lines = this.jsonLinesBuffer.split("\n");

      // Keep the last (potentially incomplete) line in the buffer
      this.jsonLinesBuffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg: IPCMessage = JSON.parse(trimmed);
          this.handleMessage(msg);
        } catch {
          // Not JSON — emit as plain stdout
          this.emit("stdout", trimmed);
        }
      }
    });
  }

  private handleMessage(msg: IPCMessage): void {
    this.lastActivity = new Date();

    switch (msg.type) {
      case "ready":
        this.emit("ready");
        break;

      case "heartbeat":
        this._metrics.lastHeartbeat = new Date();
        if (typeof msg.payload === "object" && msg.payload !== null) {
          const payload = msg.payload as { cpu?: number; memory?: number };
          this._metrics.cpuPercent = payload.cpu || 0;
          this._metrics.memoryMB = payload.memory || 0;
        }
        break;

      case "result": {
        const pending = this.pendingResponses.get(msg.id);
        if (pending) {
          clearTimeout(pending.timeout);
          pending.resolve(msg.payload);
          this.pendingResponses.delete(msg.id);
        }
        break;
      }

      case "log":
        this.emit("log", msg.payload);
        break;

      case "error":
        this.emit("workerError", msg.payload);
        break;
    }
  }

  private sendMessage(msg: IPCMessage): void {
    if (!this.process) return;

    if (this.spawnConfig?.communicationProtocol === "jsonlines") {
      // JSON lines over stdin
      if (this.process.stdin?.writable) {
        this.process.stdin.write(JSON.stringify(msg) + "\n");
      }
    } else {
      // Node IPC
      if (this.process.connected) {
        this.process.send(msg);
      }
    }
  }

  /** Resolves on "ready"; rejects at once if the process ends or cannot be started first (#130). */
  private async waitForReady(proc: ChildProcess): Promise<void> {
    return new Promise((resolve, reject) => {
      const settle = (finish: () => void) => {
        clearTimeout(timeout);
        this.off("ready", onReady);
        proc.off("exit", onExit);
        proc.off("error", onError);
        finish();
      };
      const onReady = () => settle(resolve);
      const onExit = (code: number | null, signal: NodeJS.Signals | null) =>
        settle(() =>
          reject(new Error(`Worker ${this.id} exited before it was ready (code=${code}, signal=${signal})`)),
        );
      const onError = (error: Error) => settle(() => reject(error));
      const timeout = setTimeout(
        () => settle(() => reject(new Error(`Worker ${this.id} failed to start within timeout`))),
        this.context.resourceLimits.timeoutMs,
      );

      this.once("ready", onReady);
      proc.once("exit", onExit);
      proc.once("error", onError);
    });
  }

  private async sendTaskAndWait(task: AgentTask): Promise<TaskResult> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingResponses.delete(task.id);
        reject(new Error("Task execution timeout"));
      }, task.timeout || this.context.resourceLimits.timeoutMs);

      this.pendingResponses.set(task.id, { resolve, reject, timeout });

      this.sendMessage({
        type: "task",
        id: task.id,
        timestamp: Date.now(),
        payload: task,
      });
    });
  }

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      this.sendMessage({
        type: "heartbeat",
        id: `hb-${Date.now()}`,
        timestamp: Date.now(),
        payload: null,
      });
    }, 30000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private setTaskTimeout(taskId: string, timeout: number): void {
    this.taskTimeout = setTimeout(() => {
      this.emit("task.timeout", taskId);
      this.abort();
    }, timeout);
  }

  private clearTaskTimeout(): void {
    if (this.taskTimeout) {
      clearTimeout(this.taskTimeout);
      this.taskTimeout = null;
    }
  }

  private filterEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
    const filtered: Record<string, string> = {};

    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) continue;

      const allowed = ENV_WHITELIST.some((pattern) => {
        if (typeof pattern === "string") {
          return key === pattern;
        }
        return pattern.test(key);
      });

      if (allowed) {
        filtered[key] = value;
      }
    }

    return filtered;
  }

  private isBlockedCommand(command: string): boolean {
    return BLOCKED_COMMANDS.some((pattern) => pattern.test(command));
  }
}

export default AgentWorker;
