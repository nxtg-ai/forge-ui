import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "events";
import { AgentWorkerPool } from "../AgentWorkerPool";

vi.mock("../../../utils/logger", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

describe("AgentWorkerPool restart deduplication (#150)", () => {
  let pool: AgentWorkerPool;

  beforeEach(() => {
    pool = new AgentWorkerPool({
      initialWorkers: 0,
      minWorkers: 0,
      maxWorkers: 2,
    });
    pool["_status"] = "running";
  });

  afterEach(async () => {
    await pool.shutdown();
  });

  it("does not start a second restart while the first is in flight", async () => {
    let finishRestart!: () => void;
    const restart = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRestart = resolve;
        }),
    );
    const worker = Object.assign(new EventEmitter(), {
      id: "worker-1",
      pid: 123,
      status: "crashed",
      checkHealth: vi.fn(async () => ({
        healthy: false,
        issues: ["Process not running"],
      })),
      restart,
      terminate: vi.fn(async () => {}),
      getInfo: () => ({ id: "worker-1", pid: 123, status: "idle" }),
    });

    pool["workers"].set("worker-1", worker as any);

    const first = pool["handleWorkerCrash"]("worker-1");
    const second = pool["handleWorkerCrash"]("worker-1");
    const health = pool["checkHealth"]();

    expect(restart).toHaveBeenCalledTimes(1);
    expect(worker.checkHealth).not.toHaveBeenCalled();

    finishRestart();
    await Promise.all([first, second, health]);

    expect(restart).toHaveBeenCalledTimes(1);
    expect(pool["restartingWorkers"].size).toBe(0);
    expect(pool["crashTimes"]).toHaveLength(1);
  });

  it("allows a future restart after the previous restart finishes", async () => {
    const restart = vi.fn(async () => {});
    const worker = Object.assign(new EventEmitter(), {
      id: "worker-2",
      pid: 456,
      status: "crashed",
      checkHealth: vi.fn(async () => ({
        healthy: false,
        issues: ["Process not running"],
      })),
      restart,
      terminate: vi.fn(async () => {}),
      getInfo: () => ({ id: "worker-2", pid: 456, status: "idle" }),
    });

    pool["workers"].set("worker-2", worker as any);

    await pool["handleWorkerCrash"]("worker-2");
    await pool["handleWorkerCrash"]("worker-2");

    expect(restart).toHaveBeenCalledTimes(2);
    expect(pool["crashTimes"]).toHaveLength(2);
  });
});
