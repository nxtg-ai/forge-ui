/**
 * State Management for NXTG Forge
 */

import * as path from "path";
import { ForgeState, Feature, Task } from "./types";
import { ContainedPathError, readInside, writeInside } from "./services/contained-fs";

/** The state file, relative to the project folder. */
const STATE_FILE = ".claude/state.json";
/** Byte cap for reading and writing the state file. */
const STATE_MAX_BYTES = 16 * 1024 * 1024;

export class StateManager {
  /** The project folder. Until initialize() runs, the current working folder, as before. */
  private projectRoot: string = process.cwd();
  private state: ForgeState | null = null;

  async initialize(projectPath: string): Promise<void> {
    this.projectRoot = path.resolve(projectPath);

    try {
      await this.loadState();
    } catch (error) {
      // A symlinked, hard-linked or oversized state file is refused, never replaced.
      if (error instanceof ContainedPathError) throw error;
      await this.createInitialState();
    }
  }

  async getState(): Promise<ForgeState> {
    if (!this.state) {
      await this.loadState();
    }
    return this.state!;
  }

  async addFeature(feature: Feature): Promise<void> {
    const state = await this.getState();
    state.features.push(feature);
    await this.saveState();
  }

  async updateTaskStatus(
    taskId: string,
    status: Task["status"],
  ): Promise<void> {
    const state = await this.getState();

    for (const feature of state.features) {
      const task = feature.tasks?.find((t) => t.id === taskId);
      if (task) {
        task.status = status;
        task.updatedAt = new Date().toISOString();
        break;
      }
    }

    await this.saveState();
  }

  private async loadState(): Promise<void> {
    const content = await readInside(this.projectRoot, STATE_FILE, { maxBytes: STATE_MAX_BYTES });
    if (content === null) {
      throw Object.assign(new Error(`ENOENT: ${STATE_FILE} does not exist`), { code: "ENOENT" });
    }
    this.state = JSON.parse(content);
  }

  private async saveState(): Promise<void> {
    await writeInside(this.projectRoot, STATE_FILE, JSON.stringify(this.state, null, 2), {
      mode: "replace",
      maxBytes: STATE_MAX_BYTES,
    });
  }

  private async createInitialState(): Promise<void> {
    this.state = {
      version: "3.0.0",
      initialized: new Date().toISOString(),
      features: [],
      status: "ready",
    };

    await this.saveState();
  }
}

export default StateManager;
