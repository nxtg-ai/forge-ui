/**
 * Vision Service
 * Manage canonical vision and vision capture functionality
 */

import { promises as fs } from "fs";
import * as path from "path";
import * as yaml from "js-yaml";
import { z } from "zod";
import { BaseService, ServiceConfig } from "./base-service";
import { Result, IntegrationError, ValidationError } from "../utils/result";
import { getLogger } from "../utils/logger";
import { MAX_LISTED_FILE_BYTES, readCapped, relInside, writeInside } from "./contained-fs";

const logger = getLogger("vision-service");

/** Largest vision file or capture the service writes (GHSA-c6cm-5wpm-gx44). */
const MAX_VISION_BYTES = 1024 * 1024;
import { VisionData, Goal, Metric, EngagementMode } from "../components/types";
import {
  CanonicalVision,
  StrategicGoal,
  AlignmentResult,
} from "../types/vision";

// Import parsing utilities
import {
  VisionFile,
  parseVisionFile,
  parseMarkdownSections,
  extractKeywords,
} from "./vision/parsers";

// Import formatting utilities
import {
  formatVisionAsMarkdown,
  parseVisionFromFile,
  createCanonicalFromVisionData,
  updateCanonicalFromVisionData,
  prepareVisionFrontmatter,
  generateAlignmentSuggestions,
} from "./vision/formatters";

/**
 * Vision update event
 */
export interface VisionUpdateEvent {
  type:
    | "created"
    | "updated"
    | "goal-added"
    | "goal-completed"
    | "focus-changed";
  timestamp: Date;
  data: Partial<VisionData>;
  actor: string;
}

/**
 * Vision capture data
 */
export interface VisionCaptureData {
  capturedAt: Date;
  capturedBy: string;
  engagementMode: EngagementMode;
  vision: VisionData;
  notes?: string;
  tags?: string[];
}

/**
 * Vision alignment check
 */
export interface AlignmentCheck {
  decision: string;
  aligned: boolean;
  score: number;
  violations?: string[];
  suggestions?: string[];
}

/**
 * Vision Service configuration
 */
export interface VisionServiceConfig extends ServiceConfig {
  /**
   * The project folder that visionPath and capturesPath live in. Relative paths resolve against
   * it, and writes outside it are refused. Defaults to process.cwd() at the time of the call.
   */
  projectRoot?: string;
  visionPath?: string;
  capturesPath?: string;
  autoSave?: boolean;
  validateOnSave?: boolean;
}

/**
 * Vision management service
 */
export class VisionService extends BaseService {
  private canonicalVision: CanonicalVision | null = null;
  private visionData: VisionData | null = null;
  private captures: VisionCaptureData[] = [];
  private visionHistory: VisionUpdateEvent[] = [];
  /** The vision file is there but could not be loaded, so nothing may be saved over it. */
  private notLoaded = false;

  constructor(config: VisionServiceConfig = { name: "VisionService" }) {
    super(config);

    this.config = {
      visionPath: ".claude/VISION.md",
      capturesPath: ".claude/vision-captures",
      autoSave: true,
      validateOnSave: true,
      ...config,
    };
  }

  /** The project folder writes stay inside. */
  private projectRoot(): string {
    return path.resolve((this.config as VisionServiceConfig).projectRoot ?? process.cwd());
  }

  /** A configured path resolved against the project folder. */
  private resolveInProject(configured: string): string {
    return path.resolve(this.projectRoot(), configured);
  }

  /**
   * Perform service initialization
   */
  protected async performInitialization(): Promise<void> {
    // Load canonical vision
    const loadResult = await this.loadCanonicalVision();
    if (loadResult.isErr()) {
      if (loadResult.error.code === "FILE_NOT_FOUND") {
        // Create default vision if none exists
        await this.createDefaultVision();
      } else {
        // The file is there but was not loaded: a default would replace what it holds.
        logger.error(`${loadResult.error.message}. The file is left as it is.`);
      }
    }

    // Load vision captures
    await this.loadVisionCaptures();
  }

  /**
   * Perform service cleanup
   */
  protected async performDisposal(): Promise<void> {
    // Save any pending changes
    const config = this.config as VisionServiceConfig;
    if (config.autoSave && this.visionData) {
      await this.saveVision(this.visionData);
    }

    this.canonicalVision = null;
    this.visionData = null;
    this.captures = [];
    this.visionHistory = [];
  }

  /**
   * Get current vision data
   */
  getVision(): Result<VisionData, IntegrationError> {
    if (!this.visionData) {
      return Result.err(
        new IntegrationError("No vision data available", "NO_VISION"),
      );
    }
    return Result.ok(this.visionData);
  }

  /**
   * Get canonical vision
   */
  getCanonicalVision(): Result<CanonicalVision, IntegrationError> {
    if (!this.canonicalVision) {
      return Result.err(
        new IntegrationError(
          "No canonical vision available",
          "NO_CANONICAL_VISION",
        ),
      );
    }
    return Result.ok(this.canonicalVision);
  }

  /**
   * Update vision data
   */
  async updateVision(
    update: Partial<VisionData>,
    actor = "system",
  ): Promise<Result<VisionData, IntegrationError>> {
    try {
      // It may have been repaired since. Without what the file holds, a partial update would drop the rest.
      if (this.notLoaded) await this.loadCanonicalVision();
      if (this.notLoaded) throw new Error("the vision file could not be loaded, so it is left as it is");

      // Merge with existing vision
      const newVision: VisionData = this.visionData
        ? { ...this.visionData, ...update, lastUpdated: new Date() }
        : {
            mission: update.mission ?? "",
            goals: update.goals ?? [],
            constraints: update.constraints ?? [],
            successMetrics: update.successMetrics ?? [],
            timeframe: update.timeframe ?? "",
            engagementMode: update.engagementMode,
            lastUpdated: new Date(),
            version: 1,
            ...update,
          };

      // Validate if configured
      const config = this.config as VisionServiceConfig;
      if (config.validateOnSave) {
        const validationResult = this.validateVision(newVision);
        if (validationResult.isErr()) {
          return Result.err(validationResult.error);
        }
      }

      // Update internal state
      this.visionData = newVision;

      // Record update event
      const event: VisionUpdateEvent = {
        type: "updated",
        timestamp: new Date(),
        data: update,
        actor,
      };
      this.visionHistory.push(event);
      this.emit("visionUpdate", event);

      // Auto-save if configured
      if (config.autoSave) {
        await this.saveVision(newVision);
      }

      // Update canonical vision
      if (this.canonicalVision) {
        this.canonicalVision = updateCanonicalFromVisionData(
          this.canonicalVision,
          newVision,
        );
      }

      return Result.ok(newVision);
    } catch (error) {
      return Result.err(
        new IntegrationError(
          `Failed to update vision: ${error instanceof Error ? error.message : String(error)}`,
          "UPDATE_ERROR",
        ),
      );
    }
  }

  /**
   * Save vision to file
   */
  async saveVision(
    vision: VisionData,
    mode: "replace" | "create" = "replace",
  ): Promise<Result<void, IntegrationError>> {
    try {
      if (this.notLoaded) throw new Error("the vision file could not be loaded, so it is left as it is");
      const config = this.config as VisionServiceConfig;
      const root = this.projectRoot();
      const visionPath = this.resolveInProject(config.visionPath!);

      // Prepare YAML frontmatter
      const frontmatter = prepareVisionFrontmatter(vision);

      // Prepare markdown content
      const content = formatVisionAsMarkdown(vision);

      // Combine frontmatter and content
      const fileContent = `---\n${frontmatter}---\n\n${content}`;

      // Write inside the project: refuses a path outside it and symlinked folders or files.
      await writeInside(root, relInside(root, visionPath), fileContent, {
        mode,
        maxBytes: MAX_VISION_BYTES,
      });

      this.emit("visionSaved", { path: visionPath, vision });
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(
        new IntegrationError(
          `Failed to save vision: ${error instanceof Error ? error.message : String(error)}`,
          "SAVE_ERROR",
        ),
      );
    }
  }

  /**
   * Load canonical vision from file
   */
  async loadCanonicalVision(): Promise<
    Result<CanonicalVision, IntegrationError>
  > {
    try {
      const config = this.config as VisionServiceConfig;
      const visionPath = this.resolveInProject(config.visionPath!);

      // Check if file exists
      try {
        await fs.access(visionPath);
      } catch {
        this.notLoaded = false;
        return Result.err(
          new IntegrationError("Vision file not found", "FILE_NOT_FOUND"),
        );
      }

      // Read file
      const fileContent = await readCapped(visionPath);

      // Parse YAML frontmatter
      const visionFile = parseVisionFile(fileContent);

      // Convert to VisionData
      this.visionData = parseVisionFromFile(visionFile);

      // Create canonical vision
      this.canonicalVision = createCanonicalFromVisionData(this.visionData);
      this.notLoaded = false;

      this.emit("visionLoaded", this.visionData);
      return Result.ok(this.canonicalVision);
    } catch (error) {
      this.notLoaded = true;
      return Result.err(
        new IntegrationError(
          `Failed to load vision: ${error instanceof Error ? error.message : String(error)}`,
          "LOAD_ERROR",
        ),
      );
    }
  }

  /**
   * Capture current vision state
   */
  async captureVision(
    data: VisionCaptureData,
  ): Promise<Result<void, IntegrationError>> {
    try {
      const config = this.config as VisionServiceConfig;
      const root = this.projectRoot();
      const capturesPath = this.resolveInProject(config.capturesPath!);

      // Generate filename
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const filename = `vision-capture-${timestamp}.yaml`;
      const filePath = path.join(capturesPath, filename);

      // Save capture inside the project (creates the folder; refuses symlinks and outside paths)
      const captureContent = yaml.dump(data);
      await writeInside(root, relInside(root, filePath), captureContent, {
        mode: "replace",
        maxBytes: MAX_VISION_BYTES,
      });

      // Add to captures list
      this.captures.push(data);

      this.emit("visionCaptured", data);
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(
        new IntegrationError(
          `Failed to capture vision: ${error instanceof Error ? error.message : String(error)}`,
          "CAPTURE_ERROR",
        ),
      );
    }
  }

  /**
   * Load vision captures
   */
  async loadVisionCaptures(): Promise<
    Result<VisionCaptureData[], IntegrationError>
  > {
    try {
      const config = this.config as VisionServiceConfig;
      const capturesPath = this.resolveInProject(config.capturesPath!);

      // Check if directory exists
      try {
        await fs.access(capturesPath);
      } catch {
        // Directory doesn't exist, no captures yet
        return Result.ok([]);
      }

      // Read all YAML files
      const files = await fs.readdir(capturesPath);
      const yamlFiles = files.filter(
        (f) => f.endsWith(".yaml") || f.endsWith(".yml"),
      );

      const captures: VisionCaptureData[] = [];

      for (const file of yamlFiles) {
        try {
          const content = await readCapped(path.join(capturesPath, file), {
            maxBytes: MAX_LISTED_FILE_BYTES,
          });
          const capture = yaml.load(content) as VisionCaptureData;
          captures.push(capture);
        } catch (error) {
          logger.error(`Failed to load capture ${file}: ${error}`);
        }
      }

      // Sort by capture date
      captures.sort(
        (a, b) =>
          new Date(b.capturedAt).getTime() - new Date(a.capturedAt).getTime(),
      );

      this.captures = captures;
      return Result.ok(captures);
    } catch (error) {
      return Result.err(
        new IntegrationError(
          `Failed to load captures: ${error instanceof Error ? error.message : String(error)}`,
          "LOAD_CAPTURES_ERROR",
        ),
      );
    }
  }

  /**
   * Get vision captures
   */
  getCaptures(limit?: number): VisionCaptureData[] {
    return limit ? this.captures.slice(0, limit) : this.captures;
  }

  /**
   * Check alignment with vision
   */
  checkAlignment(decision: string): Result<AlignmentCheck, IntegrationError> {
    if (!this.visionData) {
      return Result.err(
        new IntegrationError("No vision data for alignment check", "NO_VISION"),
      );
    }

    try {
      // Simple alignment scoring based on keywords
      const visionText =
        `${this.visionData.mission} ${this.visionData.goals.join(" ")}`.toLowerCase();
      const decisionText = decision.toLowerCase();

      // Check for constraint violations
      const violations: string[] = [];
      for (const constraint of this.visionData.constraints) {
        if (this.violatesConstraint(decisionText, constraint)) {
          violations.push(constraint);
        }
      }

      // Calculate alignment score
      const keywords = extractKeywords(visionText);
      const matches = keywords.filter((keyword) =>
        decisionText.includes(keyword),
      ).length;
      const score = keywords.length > 0 ? matches / keywords.length : 0;

      const aligned = score > 0.3 && violations.length === 0;

      const result: AlignmentCheck = {
        decision,
        aligned,
        score,
        violations: violations.length > 0 ? violations : undefined,
        suggestions: aligned
          ? undefined
          : generateAlignmentSuggestions(decision, this.visionData),
      };

      this.emit("alignmentChecked", result);
      return Result.ok(result);
    } catch (error) {
      return Result.err(
        new IntegrationError(
          `Alignment check failed: ${error instanceof Error ? error.message : String(error)}`,
          "ALIGNMENT_ERROR",
        ),
      );
    }
  }

  /**
   * Get vision history
   */
  getHistory(limit?: number): VisionUpdateEvent[] {
    return limit ? this.visionHistory.slice(-limit) : this.visionHistory;
  }

  /**
   * Create default vision
   */
  private async createDefaultVision(): Promise<void> {
    this.visionData = {
      mission: "Build exceptional software with AI-powered orchestration",
      goals: [
        "Maximize development velocity",
        "Ensure code quality and maintainability",
        "Automate repetitive tasks",
        "Enable seamless team collaboration",
      ],
      constraints: [
        "Maintain backward compatibility",
        "Ensure security best practices",
        "Follow SOLID principles",
        "Write comprehensive tests",
      ],
      successMetrics: [
        "Code coverage > 80%",
        "Build time < 5 minutes",
        "Zero critical security issues",
        "Developer satisfaction > 90%",
      ],
      timeframe: "6 months",
      engagementMode: "builder",
      createdAt: new Date(),
      lastUpdated: new Date(),
      version: 1,
    };

    this.canonicalVision = createCanonicalFromVisionData(this.visionData);

    // Auto-save default vision
    const config = this.config as VisionServiceConfig;
    if (config.autoSave) {
      const saved = await this.saveVision(this.visionData, "create");
      if (saved.isErr()) {
        // Someone else may have created the file since it was looked for: theirs counts.
        await this.loadCanonicalVision();
        if (this.notLoaded) {
          this.visionData = null;
          this.canonicalVision = null;
        }
      }
    }
  }

  /**
   * Validate vision data
   */
  private validateVision(vision: VisionData): Result<void, IntegrationError> {
    const VisionDataSchema = z.object({
      mission: z.string().min(1),
      goals: z.array(z.union([z.string(), z.any()])).min(1),
      constraints: z.array(z.string()),
      successMetrics: z.array(z.union([z.string(), z.any()])),
      timeframe: z.string(),
      engagementMode: z
        .enum(["ceo", "vp", "engineer", "builder", "founder"])
        .optional(),
    });

    const result = this.validate(vision, VisionDataSchema);
    if (result.isErr()) {
      return Result.err(
        new IntegrationError(
          `Invalid vision data: ${result.error.message}`,
          "VALIDATION_ERROR",
          result.error.details,
        ),
      );
    }

    return Result.ok(undefined);
  }

  /**
   * Check if decision violates constraint
   */
  private violatesConstraint(decision: string, constraint: string): boolean {
    // Simple keyword-based violation check
    const constraintKeywords = extractKeywords(constraint.toLowerCase());
    const negativeWords = ["not", "no", "avoid", "prevent", "without"];

    for (const keyword of constraintKeywords) {
      if (negativeWords.some((neg) => constraint.toLowerCase().includes(neg))) {
        // Negative constraint - check if decision contains the keyword
        if (decision.includes(keyword)) {
          return true;
        }
      }
    }

    return false;
  }
}
