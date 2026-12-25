/**
 * Runspace Manager
 *
 * Central orchestrator for multi-project management
 * Handles creation, switching, lifecycle, and persistence of runspaces
 */

import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { EventEmitter } from "events";
import { v4 as uuidv4 } from "uuid";
import {
  Runspace,
  RunspaceRegistry,
  CreateRunspaceConfig,
  RunspaceEvent,
  RunspaceBackendType,
  IRunspaceBackend,
} from "./runspace";
import { WSLBackend } from "./backends/wsl-backend";
import { getLogger } from "../utils/logger";
import { ensureDirInside, readInside, removeInside, writeInside } from "../services/contained-fs";
import { hideFromGit } from "../services/hide-from-git";

const logger = getLogger('runspace-manager');

/** What a person gave for a new project cannot be used. The message is one sentence for that person. */
export class ProjectInputError extends Error {}

const FORGE_HOME = path.join(os.homedir(), ".forge");
const REGISTRY_FILE = path.join(FORGE_HOME, "projects.json");
/** Cap for each file written into a runspace project's .forge folder. */
const MAX_PROJECT_FILE_BYTES = 1024 * 1024;

const isText = (value: unknown) => typeof value === "string" && value.trim() !== "";
const isObject = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);
/** What can be changed of a project in the list. Not its folder: another folder is another project, and has its own checks. */
const CHANGEABLE = new Map<string, (value: unknown) => boolean>([
  ["name", isText],
  ["displayName", isText],
  ["tags", (value) => Array.isArray(value) && value.every(isText)],
  ["color", isText],
  ["icon", isText],
  ["autoStart", (value) => typeof value === "boolean"],
  ["autoSuspend", (value) => typeof value === "boolean"],
  ["vision", isObject],
  ["mcpConfig", isObject],
]);

/** The path without links, or unchanged when it cannot be followed. */
const realOrSame = (folder: string) => fs.realpath(folder).catch(() => path.resolve(folder));

const isInside = (parent: string, child: string) => child.startsWith(parent + path.sep);

export class RunspaceManager extends EventEmitter {
  private runspaces = new Map<string, Runspace>();
  private activeRunspaceId: string | null = null;
  private backends = new Map<RunspaceBackendType, IRunspaceBackend>();

  constructor() {
    super();

    // Register available backends
    // WSL is the primary backend for development environments
    // Container and VM backends planned for v3.2+ multi-environment support
    this.backends.set("wsl", new WSLBackend());
  }

  /**
   * Initialize the runspace manager
   * Loads existing runspaces from disk
   */
  async initialize(): Promise<void> {
    logger.info("[RunspaceManager] Initializing...");

    // Ensure .forge directory exists
    await fs.mkdir(FORGE_HOME, { recursive: true });
    await fs.mkdir(path.join(FORGE_HOME, "cache"), { recursive: true });
    await fs.mkdir(path.join(FORGE_HOME, "logs"), { recursive: true });

    // Load registry
    await this.loadRegistry();

    logger.info(`[RunspaceManager] Loaded ${this.runspaces.size} runspaces`);

    // Auto-start runspaces if configured
    for (const runspace of this.runspaces.values()) {
      if (runspace.autoStart) {
        logger.info(`[RunspaceManager] Auto-starting: ${runspace.displayName}`);
        await this.startRunspace(runspace.id).catch((err) => {
          logger.error(`Failed to auto-start ${runspace.displayName}:`, err);
        });
      }
    }
  }

  /**
   * Create a new runspace
   */
  async createRunspace(config: CreateRunspaceConfig): Promise<Runspace> {
    logger.info(`[RunspaceManager] Creating runspace: ${config.name}`);

    const realPath = await this.checkNewProject(config);

    const runspace: Runspace = {
      id: uuidv4(),
      name: config.name,
      displayName: config.displayName || config.name,
      path: path.resolve(config.path),
      realPath,
      backendType: config.backendType || "wsl",
      status: "stopped",
      vision: config.vision,
      mcpConfig: config.mcpConfig,
      createdAt: new Date(),
      lastActive: new Date(),
      tags: config.tags || [],
      color: config.color || this.generateRandomColor(),
      icon: config.icon,
      autoStart: config.autoStart || false,
    };

    // Create project directory structure
    await this.createProjectStructure(runspace);

    // Store in memory
    this.runspaces.set(runspace.id, runspace);

    // Persist to disk
    await this.saveRegistry();

    // Emit event
    this.emit("runspace.created", { type: "runspace.created", runspace });

    logger.info(`[RunspaceManager] Created runspace: ${runspace.id}`);
    return runspace;
  }

  /**
   * Get a runspace by ID
   */
  getRunspace(id: string): Runspace | undefined {
    return this.runspaces.get(id);
  }

  /**
   * Get all runspaces
   */
  getAllRunspaces(): Runspace[] {
    return Array.from(this.runspaces.values());
  }

  /**
   * Get active runspace
   */
  getActiveRunspace(): Runspace | null {
    if (!this.activeRunspaceId) return null;
    return this.runspaces.get(this.activeRunspaceId) || null;
  }

  /**
   * Switch to a different runspace
   */
  async switchRunspace(id: string): Promise<void> {
    const runspace = this.runspaces.get(id);
    if (!runspace) {
      throw new Error(`Runspace not found: ${id}`);
    }

    await this.checkFolder(runspace);

    logger.info(
      `[RunspaceManager] Switching to runspace: ${runspace.displayName}`,
    );

    // Suspend current runspace if configured
    if (this.activeRunspaceId && this.activeRunspaceId !== id) {
      const current = this.runspaces.get(this.activeRunspaceId);
      if (current?.autoSuspend && current.status === "active") {
        await this.suspendRunspace(this.activeRunspaceId);
      }
    }

    // Set as active
    this.activeRunspaceId = id;
    runspace.lastActive = new Date();

    // Start if not active
    if (runspace.status === "stopped" || runspace.status === "suspended") {
      await this.startRunspace(id);
    }

    await this.saveRegistry();
    this.emit("runspace.activated", {
      type: "runspace.activated",
      runspaceId: id,
    });
  }

  /**
   * Start a runspace
   */
  async startRunspace(id: string): Promise<void> {
    const runspace = this.runspaces.get(id);
    if (!runspace) {
      throw new Error(`Runspace not found: ${id}`);
    }

    if (runspace.status === "active") {
      logger.info(
        `[RunspaceManager] Runspace already active: ${runspace.displayName}`,
      );
      return;
    }

    logger.info(`[RunspaceManager] Starting runspace: ${runspace.displayName}`);

    const backend = this.backends.get(runspace.backendType);
    if (!backend) {
      throw new Error(`Backend not available: ${runspace.backendType}`);
    }

    await backend.start(runspace);
    runspace.status = "active";
    runspace.lastActive = new Date();

    await this.saveRegistry();
    this.emit("runspace.updated", { type: "runspace.updated", runspace });
  }

  /**
   * Stop a runspace
   */
  async stopRunspace(id: string): Promise<void> {
    const runspace = this.runspaces.get(id);
    if (!runspace) {
      throw new Error(`Runspace not found: ${id}`);
    }

    if (runspace.status === "stopped") {
      logger.info(
        `[RunspaceManager] Runspace already stopped: ${runspace.displayName}`,
      );
      return;
    }

    logger.info(`[RunspaceManager] Stopping runspace: ${runspace.displayName}`);

    const backend = this.backends.get(runspace.backendType);
    if (backend) {
      await backend.stop(runspace);
    }

    runspace.status = "stopped";
    runspace.ptySessionId = undefined;
    runspace.wsRoomId = undefined;
    runspace.pid = undefined;

    // If this was active, clear active
    if (this.activeRunspaceId === id) {
      this.activeRunspaceId = null;
    }

    await this.saveRegistry();
    this.emit("runspace.updated", { type: "runspace.updated", runspace });
  }

  /**
   * Suspend a runspace (pause, save state)
   */
  async suspendRunspace(id: string): Promise<void> {
    const runspace = this.runspaces.get(id);
    if (!runspace) {
      throw new Error(`Runspace not found: ${id}`);
    }

    logger.info(
      `[RunspaceManager] Suspending runspace: ${runspace.displayName}`,
    );

    const backend = this.backends.get(runspace.backendType);
    if (backend) {
      await backend.suspend(runspace);
    }

    runspace.status = "suspended";

    await this.saveRegistry();
    this.emit("runspace.suspended", {
      type: "runspace.suspended",
      runspaceId: id,
    });
  }

  /**
   * Delete a runspace
   */
  async deleteRunspace(
    id: string,
    deleteFiles: boolean = false,
  ): Promise<void> {
    const runspace = this.runspaces.get(id);
    if (!runspace) {
      throw new Error(`Runspace not found: ${id}`);
    }

    logger.info(`[RunspaceManager] Deleting runspace: ${runspace.displayName}`);

    // Stop if active
    if (runspace.status === "active") {
      await this.stopRunspace(id);
    }

    // Delete project files if requested
    if (deleteFiles) {
      // Removes a real .forge folder in the project; a symlinked .forge is removed, not followed.
      await removeInside(runspace.path, ".forge", { recursive: true });
    }

    // Remove from memory
    this.runspaces.delete(id);

    // Clear active if this was active
    if (this.activeRunspaceId === id) {
      this.activeRunspaceId = null;
    }

    await this.saveRegistry();
    this.emit("runspace.deleted", { type: "runspace.deleted", runspaceId: id });
  }

  /**
   * Update runspace configuration
   */
  async updateRunspace(
    id: string,
    updates: Partial<Runspace>,
  ): Promise<Runspace> {
    const runspace = this.runspaces.get(id);
    if (!runspace) {
      throw new Error(`Runspace not found: ${id}`);
    }

    for (const [field, value] of Object.entries(updates)) {
      const fits = CHANGEABLE.get(field);
      if (!fits) throw new ProjectInputError(`"${field}" of a project cannot be changed. These can: ${[...CHANGEABLE.keys()].join(", ")}.`);
      if (!fits(value)) throw new ProjectInputError(`This value does not fit for "${field}".`);
    }
    for (const other of this.runspaces.values()) {
      if (other !== runspace && other.name === updates.name) throw new ProjectInputError(`There is a project with the name "${other.name}" already.`);
    }

    Object.assign(runspace, updates);
    await this.saveRegistry();
    this.emit("runspace.updated", { type: "runspace.updated", runspace });

    return runspace;
  }

  /**
   * Get health status of a runspace
   */
  async getRunspaceHealth(id: string) {
    const runspace = this.runspaces.get(id);
    if (!runspace) {
      throw new Error(`Runspace not found: ${id}`);
    }

    const backend = this.backends.get(runspace.backendType);
    if (!backend) {
      throw new Error(`Backend not found for type: ${runspace.backendType}`);
    }

    return await backend.getHealth(runspace);
  }

  /**
   * Create project directory structure
   */
  private async createProjectStructure(runspace: Runspace): Promise<void> {
    // Everything here lands inside the project folder, which may be someone else's repository:
    // contained-fs refuses symlinked folders and symlinked or hardlinked files (GHSA-c6cm-5wpm-gx44).
    const root = runspace.path;
    await ensureDirInside(root, ".forge/history/sessions");

    // Save initial vision if provided
    if (runspace.vision) {
      await writeInside(root, ".forge/vision.json", JSON.stringify(runspace.vision, null, 2), {
        maxBytes: MAX_PROJECT_FILE_BYTES,
      });
    }

    // Save MCP config if provided
    if (runspace.mcpConfig) {
      await writeInside(root, ".forge/mcp-config.json", JSON.stringify(runspace.mcpConfig, null, 2), {
        maxBytes: MAX_PROJECT_FILE_BYTES,
      });
    }

    // Adding a project is no change to it in git. A .gitignore that is there can be the orchestrator's
    // and stays. A link in its place is refused here; hideFromGit would only pass over it.
    await readInside(root, ".forge/.gitignore", { maxBytes: MAX_PROJECT_FILE_BYTES });
    // The last two are what the governance hides when it comes first.
    await hideFromGit(root, ".forge", [".gitignore", "history/", "*.log", "cache/", "governance-runtime.json*", "checkpoints/"]);
  }

  /** Refuse a new project that cannot be one. Adding it writes a .forge folder, so this comes first. Gives where the path leads. */
  private async checkNewProject(config: CreateRunspaceConfig): Promise<string> {
    if (typeof config.name !== "string" || !config.name.trim()) throw new ProjectInputError("Give the project a name.");
    if (typeof config.path !== "string" || !path.isAbsolute(config.path)) {
      throw new ProjectInputError("Give the whole path of the folder, from the root on, for example /home/you/my-shop.");
    }
    const real = await fs.realpath(config.path).catch(() => {
      throw new ProjectInputError(`Path does not exist: ${config.path}`);
    });
    if (!(await fs.stat(real)).isDirectory()) throw new ProjectInputError(`This is not a folder: ${config.path}`);
    if (real === path.parse(real).root) throw new ProjectInputError("The root of the disk cannot be a project. Choose a folder in it.");
    const home = await realOrSame(os.homedir());
    if (real === home) throw new ProjectInputError("Your home folder cannot be a project. Choose a folder in it.");
    if (isInside(real, home)) throw new ProjectInputError("This folder holds your home folder, so it cannot be a project.");

    for (const runspace of this.runspaces.values()) {
      if (runspace.name === config.name) throw new ProjectInputError(`There is a project with the name "${config.name}" already.`);
      if ((await realOrSame(runspace.path)) === real) throw new ProjectInputError(`This folder is in the list already: "${runspace.displayName}".`);
    }
    return real;
  }

  /**
   * Opening a project writes into its folder, and would make a missing one anew. So the folder has to be
   * there, and has to be the one that was added: a link in its place can lead to somebody else's files.
   */
  private async checkFolder(runspace: Runspace): Promise<void> {
    const real = await fs.realpath(runspace.path).catch(() => null);
    if (real === null || !(await fs.stat(real)).isDirectory()) {
      throw new ProjectInputError(`The folder of "${runspace.displayName}" is not there any more: ${runspace.path}`);
    }
    if (runspace.realPath !== undefined && runspace.realPath !== real) {
      throw new ProjectInputError(`The path of "${runspace.displayName}" leads to another folder now: ${real}. Delete it from the list and add it again.`);
    }
    runspace.realPath = real;
  }

  /**
   * After a start, the open project is the folder that forge-ui was started in: its entry when it is
   * in the list, else none. Without this, a server that was killed came back with the project that was
   * open then, while the vision and the governance were those of the start folder.
   */
  async openStartFolder(root: string): Promise<void> {
    const real = await realOrSame(root);
    this.activeRunspaceId = null;
    for (const runspace of this.runspaces.values()) {
      if ((await realOrSame(runspace.path)) !== real) continue;
      // Not a reason to fail the start: the folder is open anyway, only without its entry in the list.
      await this.switchRunspace(runspace.id).catch((error) => logger.warn(`${runspace.displayName} could not be opened at the start:`, error));
      return;
    }
  }

  /**
   * Load registry from disk
   */
  private async loadRegistry(): Promise<void> {
    try {
      const data = await fs.readFile(REGISTRY_FILE, "utf-8");
      const registry: RunspaceRegistry = JSON.parse(data);

      // Convert date strings back to Date objects
      for (const runspace of registry.runspaces) {
        // One damaged entry must not keep the server from starting, or the others out of the list.
        if (typeof runspace?.id !== "string" || typeof runspace.path !== "string") {
          logger.warn("[RunspaceManager] An entry without an id or a path is left out", { entry: runspace });
          continue;
        }
        runspace.createdAt = new Date(runspace.createdAt);
        runspace.lastActive = new Date(runspace.lastActive);
        if (runspace.state?.lastUpdate) {
          runspace.state.lastUpdate = new Date(runspace.state.lastUpdate);
        }
        this.runspaces.set(runspace.id, runspace);
      }

      this.activeRunspaceId = registry.activeRunspaceId;
    } catch (error: unknown) {
      const isNodeError = error instanceof Error && "code" in error;
      if (!isNodeError || (error as NodeJS.ErrnoException).code !== "ENOENT") {
        logger.error("[RunspaceManager] Error loading registry:", error);
      }
      // File doesn't exist yet, that's fine
    }
  }

  /**
   * Save registry to disk
   */
  private async saveRegistry(): Promise<void> {
    const registry: RunspaceRegistry = {
      runspaces: Array.from(this.runspaces.values()),
      activeRunspaceId: this.activeRunspaceId,
      version: "1.0",
      lastSync: new Date(),
    };

    await fs.writeFile(REGISTRY_FILE, JSON.stringify(registry, null, 2));
  }

  /**
   * Generate a random color for visual identification
   */
  private generateRandomColor(): string {
    const colors = [
      "#8B5CF6", // Purple
      "#3B82F6", // Blue
      "#10B981", // Green
      "#F59E0B", // Orange
      "#EF4444", // Red
      "#EC4899", // Pink
      "#14B8A6", // Teal
      "#F97316", // Orange-red
    ];
    return colors[Math.floor(Math.random() * colors.length)];
  }

  /**
   * Cleanup on shutdown
   */
  async shutdown(): Promise<void> {
    logger.info("[RunspaceManager] Shutting down...");

    // Stop all active runspaces
    for (const [id, runspace] of this.runspaces.entries()) {
      if (runspace.status === "active") {
        await this.stopRunspace(id);
      }
    }

    await this.saveRegistry();
  }
}
