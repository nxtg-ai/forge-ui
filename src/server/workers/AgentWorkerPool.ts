/**
 * Agent Worker Pool - Main pool manager
 * Orchestrates multiple agent workers for parallel execution
 */

import { EventEmitter } from "events";
import { v4 as uuidv4 } from "uuid";
import {
  PoolConfig,
  PoolMetrics,
  PoolStatus,
  PoolEvent,
  AgentTask,
  TaskResult,
  TaskStatus,
  TaskAssignment,
  WorkerInfo,
  DEFAULT_POOL_CONFIG,
  DEFAULT_RESOURCE_LIMITS,
} from "./types";
import { AgentWorker } from "./AgentWorker";
import { TaskQueue } from "./TaskQueue";
import { getLogger } from "../../utils/logger";

const logger = getLogger('agent-worker-pool');

/** Window and threshold for treating repeated worker crashes as a crash loop. */
export const CRASH_WINDOW_MS = 5 * 60 * 1000;
export const CRASH_LOOP_THRESHOLD = 3;

export class AgentWorkerPool extends EventEmitter {
  private config: PoolConfig;
  private workers: Map<string, AgentWorker> = new Map();
  /** Workers whose first start has not finished. Not counted as workers, but shutdown stops them. */
  private startingWorkers: Set<AgentWorker> = new Set();
  /** Workers currently inside handleWorkerCrash so exit and health checks cannot double-restart. */
  private restartingWorkers: Set<string> = new Set();
  /** The newest start or restart failed, so an empty pool is a fault, not a choice. */
  private lastStartFailed = false;
  private taskQueue: TaskQueue;
  private taskAssignments: Map<string, TaskAssignment> = new Map();
  private runningTasks: Map<
    string,
    { task: AgentTask; workerId: string; startTime: number }
  > = new Map();

  private _status: PoolStatus["status"] = "stopped";
  /** When workers crashed, for the crash-loop check (DIRECTIVE-NXTG-20261014-15 item 4). */
  private crashTimes: number[] = [];
  private startedAt: Date | null = null;
  private lastScaleOperation: PoolStatus["lastScaleOperation"];

  private scaleTimer: NodeJS.Timeout | null = null;
  private healthTimer: NodeJS.Timeout | null = null;
  private dispatchTimer: NodeJS.Timeout | null = null;

  private totalTasksCompleted = 0;
  private totalTasksFailed = 0;
  private taskDurations: number[] = [];

  constructor(config: Partial<PoolConfig> = {}) {
    super();
    this.config = { ...DEFAULT_POOL_CONFIG, ...config };
    this.taskQueue = new TaskQueue();
  }

  /**
   * Initialize and start the pool
   */
  async initialize(): Promise<void> {
    if (this._status !== "stopped") {
      throw new Error("Pool already initialized");
    }

    this._status = "starting";
    this.startedAt = new Date();
    this.emitEvent({ type: "pool.status", status: this.getStatus() });

    logger.info(
      `[WorkerPool] Initializing with ${this.config.initialWorkers} workers`,
    );

    // Spawn initial workers
    const spawnPromises: Promise<void>[] = [];
    for (let i = 0; i < this.config.initialWorkers; i++) {
      spawnPromises.push(this.spawnWorker());
    }

    await Promise.all(spawnPromises);

    // shutdown() ran while the workers were starting: do not bring the pool back.
    if (this.isStopped()) return;

    // Workers that never started must not read as a running pool (#130).
    this._status = this.settledStatus();
    this.emitEvent({ type: "pool.status", status: this.getStatus() });

    // Start background processes
    this.startScaleMonitor();
    this.startHealthMonitor();
    this.startTaskDispatcher();

    logger.info(`[WorkerPool] Initialized with ${this.workers.size} workers`);
  }

  /**
   * Shutdown the pool
   */
  async shutdown(): Promise<void> {
    logger.info("[WorkerPool] Shutting down...");

    this._status = "stopped";
    this.stopTimers();

    // Terminate all workers, those still starting included
    await Promise.all(
      [...this.workers.values(), ...this.startingWorkers].map((w) => w.terminate()),
    );

    this.workers.clear();
    this.taskQueue.clear();
    this.taskAssignments.clear();
    this.runningTasks.clear();

    this.emitEvent({ type: "pool.status", status: this.getStatus() });
    logger.info("[WorkerPool] Shutdown complete");
  }

  /**
   * Submit a task for execution
   */
  async submitTask(task: Omit<AgentTask, "id" | "createdAt">): Promise<string> {
    const fullTask: AgentTask = {
      ...task,
      id: uuidv4(),
      createdAt: new Date(),
      maxRetries: task.maxRetries ?? 3,
      retryCount: 0,
    };

    this.taskQueue.enqueue(fullTask);
    this.emitEvent({ type: "task.queued", task: fullTask });

    logger.info(
      `[WorkerPool] Task queued: ${fullTask.id} (${fullTask.type}: ${fullTask.command})`,
    );

    // Trigger immediate dispatch
    this.dispatchTasks();

    return fullTask.id;
  }

  /**
   * Cancel a task
   */
  async cancelTask(taskId: string): Promise<boolean> {
    // Check if in queue
    if (this.taskQueue.remove(taskId)) {
      this.emitEvent({ type: "task.cancelled", taskId });
      return true;
    }

    // Check if running
    const running = this.runningTasks.get(taskId);
    if (running) {
      const worker = this.workers.get(running.workerId);
      if (worker) {
        await worker.abort();
        this.runningTasks.delete(taskId);
        this.emitEvent({ type: "task.cancelled", taskId });
        return true;
      }
    }

    return false;
  }

  /**
   * Get task status
   */
  getTaskStatus(taskId: string): TaskStatus | null {
    if (this.taskQueue.getTask(taskId)) return "queued";
    if (this.runningTasks.has(taskId)) return "running";
    const assignment = this.taskAssignments.get(taskId);
    return assignment?.status || null;
  }

  /**
   * Get worker by ID
   */
  getWorker(workerId: string): WorkerInfo | null {
    const worker = this.workers.get(workerId);
    return worker?.getInfo() || null;
  }

  /**
   * Get all workers
   */
  getAllWorkers(): WorkerInfo[] {
    return Array.from(this.workers.values()).map((w) => w.getInfo());
  }

  /**
   * Get pool status
   */
  getStatus(): PoolStatus {
    return {
      status: this._status,
      metrics: this.getMetrics(),
      workers: this.getAllWorkers(),
      lastScaleOperation: this.lastScaleOperation,
    };
  }

  /**
   * Get pool metrics
   */
  getMetrics(): PoolMetrics {
    const workers = Array.from(this.workers.values());
    const activeWorkers = workers.filter((w) => w.status === "busy").length;
    const idleWorkers = workers.filter((w) => w.status === "idle").length;
    const errorWorkers = workers.filter(
      (w) => w.status === "error" || w.status === "crashed",
    ).length;

    const avgDuration =
      this.taskDurations.length > 0
        ? this.taskDurations.reduce((a, b) => a + b, 0) /
          this.taskDurations.length
        : 0;

    return {
      totalWorkers: workers.length,
      activeWorkers,
      idleWorkers,
      errorWorkers,
      tasksQueued: this.taskQueue.size(),
      tasksRunning: this.runningTasks.size,
      tasksCompleted: this.totalTasksCompleted,
      tasksFailed: this.totalTasksFailed,
      avgTaskDuration: avgDuration,
      avgQueueWaitTime: this.taskQueue.getAverageWaitTime(),
      utilization: workers.length > 0 ? activeWorkers / workers.length : 0,
      uptime: this.startedAt ? Date.now() - this.startedAt.getTime() : 0,
      recentCrashes: this.recentCrashCount(),
    };
  }

  /**
   * Scale up the pool
   */
  async scaleUp(count: number = this.config.scaleUpStep): Promise<void> {
    const currentCount = this.workers.size;
    const targetCount = Math.min(currentCount + count, this.config.maxWorkers);
    const toAdd = targetCount - currentCount;

    if (toAdd <= 0) return;

    this._status = "scaling";
    logger.info(`[WorkerPool] Scaling up: adding ${toAdd} workers`);

    const promises: Promise<void>[] = [];
    for (let i = 0; i < toAdd; i++) {
      promises.push(this.spawnWorker());
    }

    await Promise.all(promises);
    if (this.isStopped()) return;

    this.lastScaleOperation = {
      direction: "up",
      count: toAdd,
      timestamp: new Date(),
    };
    // Scaling must not mask a crash loop (review): settle, do not force "running".
    this._status = this.settledStatus();
    this.emitEvent({ type: "pool.scaled", direction: "up", count: toAdd });
  }

  /**
   * Scale down the pool
   */
  async scaleDown(count: number = this.config.scaleDownStep): Promise<void> {
    const currentCount = this.workers.size;
    const targetCount = Math.max(currentCount - count, this.config.minWorkers);
    const toRemove = currentCount - targetCount;

    if (toRemove <= 0) return;

    this._status = "scaling";
    logger.info(`[WorkerPool] Scaling down: removing ${toRemove} workers`);

    // Remove idle workers first
    const idleWorkers = Array.from(this.workers.values())
      .filter((w) => w.status === "idle")
      .slice(0, toRemove);

    for (const worker of idleWorkers) {
      await worker.terminate();
      this.workers.delete(worker.id);
    }
    if (this.isStopped()) return;

    this.lastScaleOperation = {
      direction: "down",
      count: idleWorkers.length,
      timestamp: new Date(),
    };
    // Scaling must not mask a crash loop (review): settle, do not force "running".
    this._status = this.settledStatus();
    this.emitEvent({
      type: "pool.scaled",
      direction: "down",
      count: idleWorkers.length,
    });
  }

  // Private methods

  private isStopped(): boolean {
    return this._status === "stopped";
  }

  private async spawnWorker(): Promise<void> {
    if (this.isStopped()) return;

    const workerId = `worker-${uuidv4().slice(0, 8)}`;
    const worker = new AgentWorker(workerId, DEFAULT_RESOURCE_LIMITS, this.config.spawnConfig);

    // Set up event handlers
    worker.on("status", (status) => {
      this.emitEvent({ type: "worker.status", workerId, status });
    });

    worker.on("task.completed", ({ taskId, result }) => {
      this.handleTaskComplete(taskId, result);
    });

    worker.on("task.failed", ({ taskId, error }) => {
      this.handleTaskFailed(taskId, error);
    });

    worker.on("crashed", () => {
      this.handleWorkerCrash(workerId);
    });

    worker.on("error", (error) => {
      logger.error(`[WorkerPool] Worker ${workerId} error:`, error);
      this.emitEvent({ type: "worker.error", workerId, error: String(error) });
    });

    this.startingWorkers.add(worker);
    try {
      await worker.spawn();
      if (this.isStopped()) {
        await worker.terminate();
        return;
      }
      this.workers.set(workerId, worker);
      this.lastStartFailed = false;
      // A replacement ends "degraded" at once; "starting" and "scaling" settle by themselves.
      if (this._status === "running" || this._status === "degraded") this._status = this.settledStatus();
      this.emitEvent({ type: "worker.started", workerId, pid: worker.pid });
      logger.info(
        `[WorkerPool] Worker ${workerId} spawned (pid: ${worker.pid})`,
      );
    } catch (error) {
      // shutdown() ended it on purpose.
      if (this.isStopped()) return;
      this.recordFailedStart();
      logger.error(`[WorkerPool] Failed to spawn worker ${workerId}:`, error);
    } finally {
      this.startingWorkers.delete(worker);
    }
  }

  private dispatchTasks(): void {
    while (!this.taskQueue.isEmpty()) {
      // Find idle worker
      const idleWorker = Array.from(this.workers.values()).find(
        (w) => w.status === "idle",
      );
      if (!idleWorker) break;

      const task = this.taskQueue.dequeue();
      if (!task) break;

      this.assignTaskToWorker(task, idleWorker);
    }
  }

  private async assignTaskToWorker(
    task: AgentTask,
    worker: AgentWorker,
  ): Promise<void> {
    const assignment: TaskAssignment = {
      taskId: task.id,
      workerId: worker.id,
      assignedAt: new Date(),
      status: "assigned",
    };

    this.taskAssignments.set(task.id, assignment);
    this.runningTasks.set(task.id, {
      task,
      workerId: worker.id,
      startTime: Date.now(),
    });

    this.emitEvent({
      type: "task.assigned",
      taskId: task.id,
      workerId: worker.id,
    });
    logger.info(`[WorkerPool] Task ${task.id} assigned to worker ${worker.id}`);

    // Execute (don't await - runs async)
    worker.execute(task).catch((error) => {
      logger.error(`[WorkerPool] Task ${task.id} execution error:`, error);
    });
  }

  /** The worker is done with the task, well or not. It is not tried again here: an agent may have done half of it. */
  private handleTaskComplete(taskId: string, result: TaskResult): void {
    const running = this.runningTasks.get(taskId);
    if (!running) return;

    this.runningTasks.delete(taskId);
    if (result.success) this.totalTasksCompleted++;
    else this.totalTasksFailed++;
    this.taskDurations.push(result.duration);

    // Keep only last 100 durations
    if (this.taskDurations.length > 100) {
      this.taskDurations.shift();
    }

    const assignment = this.taskAssignments.get(taskId);
    if (assignment) {
      assignment.status = result.success ? "completed" : "failed";
    }

    if (result.success) {
      this.emitEvent({ type: "task.completed", taskId, result });
      logger.info(`[WorkerPool] Task ${taskId} completed (${result.duration}ms)`);
    } else {
      const error = result.error || `exit code ${result.exitCode ?? "unknown"}`;
      this.emitEvent({ type: "task.failed", taskId, error });
      logger.info(`[WorkerPool] Task ${taskId} failed: ${error}`);
    }

    // Dispatch more tasks
    this.dispatchTasks();
  }

  private handleTaskFailed(taskId: string, error: string): void {
    const running = this.runningTasks.get(taskId);
    if (!running) return;

    const task = running.task;
    this.runningTasks.delete(taskId);

    // Check for retry
    if ((task.retryCount || 0) < (task.maxRetries || 0)) {
      logger.info(
        `[WorkerPool] Retrying task ${taskId} (attempt ${(task.retryCount || 0) + 1})`,
      );
      task.retryCount = (task.retryCount || 0) + 1;
      this.taskQueue.enqueue(task);
    } else {
      this.totalTasksFailed++;
      const assignment = this.taskAssignments.get(taskId);
      if (assignment) {
        assignment.status = "failed";
      }
      this.emitEvent({ type: "task.failed", taskId, error });
      logger.info(`[WorkerPool] Task ${taskId} failed: ${error}`);
    }

    // Dispatch more tasks
    this.dispatchTasks();
  }

  /** "degraded" during a crash loop or with an empty pool; otherwise "running". */
  private settledStatus(): PoolStatus["status"] {
    const crashLoop = this.recentCrashCount() >= CRASH_LOOP_THRESHOLD;
    const empty = this.workers.size === 0 && (this.config.minWorkers > 0 || this.lastStartFailed);
    return crashLoop || empty ? "degraded" : "running";
  }

  private recordFailedStart(): void {
    this.crashTimes.push(Date.now());
    this.lastStartFailed = true;
  }

  /** Crashes inside the window; older entries are dropped. */
  private recentCrashCount(): number {
    const cutoff = Date.now() - CRASH_WINDOW_MS;
    this.crashTimes = this.crashTimes.filter((t) => t >= cutoff);
    return this.crashTimes.length;
  }

  private async handleWorkerCrash(workerId: string): Promise<void> {
    if (this.isStopped() || this.restartingWorkers.has(workerId)) return;

    this.restartingWorkers.add(workerId);
    try {
      logger.info(`[WorkerPool] Worker ${workerId} crashed, respawning...`);
      this.crashTimes.push(Date.now());

      const worker = this.workers.get(workerId);
      if (worker) {
        // Find any task assigned to this worker and re-queue
        for (const [taskId, running] of this.runningTasks.entries()) {
          if (running.workerId === workerId) {
            this.runningTasks.delete(taskId);
            running.task.retryCount = (running.task.retryCount || 0) + 1;
            this.taskQueue.enqueue(running.task);
          }
        }

        // Respawn worker
        try {
          await worker.restart();
          this.lastStartFailed = false;
          this.emitEvent({ type: "worker.started", workerId, pid: worker.pid });
        } catch (error) {
          // shutdown() interrupted the restart: no crash, and no replacement.
          if (this.isStopped()) return;
          this.recordFailedStart();
          logger.error(
            `[WorkerPool] Failed to respawn worker ${workerId}:`,
            error,
          );
          this.workers.delete(workerId);
          // Do not leave an empty pool "running" until the next health tick.
          if (this._status === "running") this._status = this.settledStatus();
          this.emitEvent({
            type: "worker.stopped",
            workerId,
            reason: "respawn_failed",
          });

          // Spawn replacement if below minimum
          if (this.workers.size < this.config.minWorkers) {
            await this.spawnWorker();
          }
        }
      }
    } finally {
      this.restartingWorkers.delete(workerId);
    }
  }

  private startScaleMonitor(): void {
    this.scaleTimer = setInterval(() => {
      this.checkScaling();
    }, this.config.scaleInterval);
  }

  private checkScaling(): void {
    if (this._status !== "running") return;

    // Check cooldown
    if (this.lastScaleOperation) {
      const timeSinceLastScale =
        Date.now() - this.lastScaleOperation.timestamp.getTime();
      if (timeSinceLastScale < this.config.cooldownPeriod) return;
    }

    const metrics = this.getMetrics();

    if (
      metrics.utilization > this.config.scaleUpThreshold &&
      this.workers.size < this.config.maxWorkers
    ) {
      this.scaleUp();
    } else if (
      metrics.utilization < this.config.scaleDownThreshold &&
      this.workers.size > this.config.minWorkers
    ) {
      this.scaleDown();
    }
  }

  private startHealthMonitor(): void {
    this.healthTimer = setInterval(() => {
      this.checkHealth();
    }, this.config.healthCheckInterval);
  }

  private async checkHealth(): Promise<void> {
    for (const worker of this.workers.values()) {
      if (this.restartingWorkers.has(worker.id)) continue;
      const health = await worker.checkHealth();
      if (!health.healthy) {
        logger.warn(
          `[WorkerPool] Worker ${worker.id} unhealthy: ${health.issues.join(', ')}`,
        );
        if (health.issues.includes("Process not running")) {
          await this.handleWorkerCrash(worker.id);
        }
      }
    }

    // shutdown() may have run during the checks above.
    if (this.isStopped()) return;

    // Check for degraded state
    const errorCount = Array.from(this.workers.values()).filter(
      (w) => w.status === "error" || w.status === "crashed",
    ).length;

    // A crash loop (workers exit and respawn) or an empty pool is not
    // healthy, even when no worker is in an error state at this instant.
    if (errorCount > this.workers.size * 0.5 || this.settledStatus() === "degraded") {
      this._status = "degraded";
    } else if (this._status === "degraded") {
      this._status = "running";
    }
  }

  private startTaskDispatcher(): void {
    this.dispatchTimer = setInterval(() => {
      this.dispatchTasks();
    }, 1000);
  }

  private stopTimers(): void {
    if (this.scaleTimer) clearInterval(this.scaleTimer);
    if (this.healthTimer) clearInterval(this.healthTimer);
    if (this.dispatchTimer) clearInterval(this.dispatchTimer);
    this.scaleTimer = null;
    this.healthTimer = null;
    this.dispatchTimer = null;
  }

  private emitEvent(event: PoolEvent): void {
    this.emit(event.type, event);
    this.emit("event", event);
  }
}

export default AgentWorkerPool;
