import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AgentWorkerPool } from "../AgentWorkerPool";

vi.mock("../../../utils/logger", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

describe("AgentWorkerPool scaleUp actual count (#150)", () => {
  let pool: AgentWorkerPool;

  beforeEach(() => {
    pool = new AgentWorkerPool({
      initialWorkers: 0,
      minWorkers: 0,
      maxWorkers: 4,
    });
    pool["_status"] = "running";
  });

  afterEach(async () => {
    await pool.shutdown();
  });

  it("throws and does not emit pool.scaled when all new workers fail to start", async () => {
    const events: any[] = [];
    pool.on("pool.scaled", (ev) => events.push(ev));
    vi.spyOn(pool as any, "spawnWorker").mockResolvedValue(false);

    await expect(pool.scaleUp(2)).rejects.toThrow(
      "Failed to start any of 2 requested worker(s)",
    );
    expect(events).toHaveLength(0);
    expect(pool.getStatus().lastScaleOperation).toBeUndefined();
  });

  it("reports only the workers that actually started on partial success", async () => {
    const events: any[] = [];
    pool.on("pool.scaled", (ev) => events.push(ev));
    vi.spyOn(pool as any, "spawnWorker")
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    await pool.scaleUp(3);

    expect(pool.getStatus().lastScaleOperation?.count).toBe(2);
    expect(events).toEqual([{ type: "pool.scaled", direction: "up", count: 2 }]);
  });
});
