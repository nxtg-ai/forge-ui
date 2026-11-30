/**
 * Initialization Service
 * Handles NXTG-Forge project initialization and setup
 */

import { BaseService } from "./base-service";
import { Result, IntegrationError, ValidationError } from "../utils/result";
import * as fs from "fs/promises";
import * as path from "path";
import { ContainedPathError, ensureDirInside, readInside, writeInside } from "./contained-fs";
import {
  type ProjectType,
  type ExistingSetup,
  type ProjectDetection,
  type InitOptions,
  type InitResult,
  type GovernanceConstitution,
  InitOptionsSchema,
  MAX_DIRECTIVE_LENGTH,
  MAX_GOAL_LENGTH,
  MAX_GOALS_COUNT,
  AGENT_TEMPLATES,
  canonicalizeProjectType,
  sanitizeInitText,
  generateConfig,
  generateCompleteClaude,
  generateForgeSection,
  detectProjectType as detectProjectTypeUtil,
  checkExistingSetup as checkExistingSetupUtil,
} from "./init";

// Byte caps for the files init writes (GHSA-c6cm-5wpm-gx44).
const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_AGENT_BYTES = 64 * 1024;
const MAX_GOVERNANCE_BYTES = 1024 * 1024;
const MAX_CLAUDE_MD_BYTES = 4 * 1024 * 1024;
const AGENT_TEMPLATE_FILES: ReadonlyArray<[string, string]> = [
  ["starter-general.md", AGENT_TEMPLATES.general],
  ["starter-react.md", AGENT_TEMPLATES.react],
  ["starter-node.md", AGENT_TEMPLATES.node],
  ["starter-python.md", AGENT_TEMPLATES.python],
  ["starter-fullstack.md", AGENT_TEMPLATES.fullstack],
];

// Re-export types for backward compatibility
export type {
  ProjectType,
  ExistingSetup,
  ProjectDetection,
  InitOptions,
  InitResult,
};

/**
 * Initialization Service
 * Handles project setup, detection, and scaffolding
 */
export class InitService extends BaseService {
  private projectRoot: string;

  constructor(projectRoot: string) {
    super({ name: "init-service" });
    this.projectRoot = projectRoot;
  }

  protected async performInitialization(): Promise<void> {
    // Verify project root exists
    try {
      await fs.access(this.projectRoot);
    } catch {
      throw new IntegrationError(
        "Project root does not exist",
        "INVALID_PROJECT_ROOT",
      );
    }
  }

  protected async performDisposal(): Promise<void> {
    // No cleanup needed
  }

  /**
   * Detect project type based on files present
   */
  async detectProjectType(): Promise<
    Result<ProjectDetection, IntegrationError>
  > {
    return detectProjectTypeUtil(this.projectRoot);
  }

  /**
   * Check for existing NXTG-Forge setup
   */
  async checkExistingSetup(): Promise<Result<ExistingSetup, IntegrationError>> {
    return checkExistingSetupUtil(this.projectRoot);
  }

  /**
   * Scaffold the NXTG-Forge harness structure
   */
  async scaffoldHarness(
    projectType: ProjectType,
  ): Promise<Result<string[], IntegrationError>> {
    try {
      const safeProjectType = canonicalizeProjectType(projectType);
      const createdPaths: string[] = [];

      // Create directory structure
      const directories = [
        ".claude/forge",
        ".claude/forge/agents",
        ".claude/forge/memory",
        ".claude/forge/memory/sessions",
        ".claude/forge/memory/context",
        ".claude/plans",
        ".claude/skills",
      ];

      // Every folder and file stays inside the project: no symlinked folder
      // on the way, no symlinked or hardlinked file (contained-fs.ts).
      for (const dir of directories) {
        await ensureDirInside(this.projectRoot, dir);
        createdPaths.push(dir);
      }

      await writeInside(this.projectRoot, ".claude/forge/config.yml", generateConfig(safeProjectType), {
        maxBytes: MAX_CONFIG_BYTES,
      });
      createdPaths.push(".claude/forge/config.yml");

      // Create starter agent templates
      await this.createStarterAgentTemplates();
      createdPaths.push(".claude/forge/agents/starter-general.md");

      return Result.ok(createdPaths);
    } catch (error) {
      if (error instanceof ContainedPathError && error.isRefusal) {
        return Result.err(containedPathIntegrationError(error));
      }
      return Result.err(
        new IntegrationError(
          `Failed to scaffold harness: ${error instanceof Error ? error.message : String(error)}`,
          "SCAFFOLD_ERROR",
        ),
      );
    }
  }

  /**
   * Copy starter agents based on project type
   */
  async copyStarterAgents(
    projectType: ProjectType,
  ): Promise<Result<string[], IntegrationError>> {
    try {
      const copiedAgents: string[] = [];
      // Source: template agents in the forge harness (.claude/forge/agents).
      // Target: the project's active agents folder (.claude/agents), where
      // Claude Code looks. Both are read and written without following links.
      await ensureDirInside(this.projectRoot, ".claude/agents");

      // Determine which agents to copy based on project type
      const agentsToCopy = ["starter-general.md"];

      switch (projectType) {
        case "react":
          agentsToCopy.push("starter-react.md");
          break;
        case "node":
          agentsToCopy.push("starter-node.md");
          break;
        case "python":
          agentsToCopy.push("starter-python.md");
          break;
        case "fullstack":
          agentsToCopy.push("starter-fullstack.md", "starter-react.md");
          break;
      }

      // Copy each agent from forge templates to project agents
      for (const agentFile of agentsToCopy) {
        const content = await readInside(this.projectRoot, `.claude/forge/agents/${agentFile}`, {
          maxBytes: MAX_AGENT_BYTES,
        });
        if (content === null) {
          continue; // no such template in the harness
        }
        await writeInside(this.projectRoot, `.claude/agents/${agentFile}`, content, {
          maxBytes: MAX_AGENT_BYTES,
        });
        copiedAgents.push(agentFile.replace(".md", ""));
      }

      return Result.ok(copiedAgents);
    } catch (error) {
      if (error instanceof ContainedPathError && error.isRefusal) {
        return Result.err(containedPathIntegrationError(error));
      }
      return Result.err(
        new IntegrationError(
          `Failed to copy starter agents: ${error instanceof Error ? error.message : String(error)}`,
          "AGENT_COPY_ERROR",
        ),
      );
    }
  }

  /**
   * Initialize governance.json
   */
  async initializeGovernance(
    directive: string,
    goals?: string[],
  ): Promise<Result<void, IntegrationError>> {
    try {
      const safeDirective = sanitizeInitText(directive, MAX_DIRECTIVE_LENGTH);
      const safeGoals = (goals || [])
        .slice(0, MAX_GOALS_COUNT)
        .map((g) => sanitizeInitText(g, MAX_GOAL_LENGTH));

      const constitution: GovernanceConstitution = {
        directive: safeDirective,
        vision: safeGoals,
        status: "ACTIVE",
        confidence: 100,
        updatedBy: "/frg-init wizard",
        updatedAt: new Date().toISOString(),
      };

      const governance = {
        version: 1,
        timestamp: new Date().toISOString(),
        constitution,
        workstreams: [],
        sentinelLog: [
          {
            id: "log-1",
            timestamp: Date.now(),
            type: "INFO",
            severity: "low",
            category: "initialization",
            source: "init-service",
            message: "NXTG-Forge initialized successfully",
            context: {
              directive: safeDirective,
              goals: safeGoals,
            },
            actionRequired: false,
          },
        ],
        metadata: {
          sessionId: `init-${Date.now()}`,
          projectPath: this.projectRoot,
          forgeVersion: "3.0.0",
          lastSync: new Date().toISOString(),
        },
      };

      const serialized = JSON.stringify(governance, null, 2);
      await writeInside(this.projectRoot, ".claude/governance.json", serialized, {
        maxBytes: MAX_GOVERNANCE_BYTES,
      });

      return Result.ok(undefined);
    } catch (error) {
      if (error instanceof ContainedPathError && error.isRefusal) {
        return Result.err(containedPathIntegrationError(error));
      }
      return Result.err(
        new IntegrationError(
          `Failed to initialize governance: ${error instanceof Error ? error.message : String(error)}`,
          "GOVERNANCE_INIT_ERROR",
        ),
      );
    }
  }

  /**
   * Write the Forge section of CLAUDE.md.
   *
   * CLAUDE.md is read by coding agents as instructions, so this never puts
   * request text in it (the directive stays in .claude/governance.json) and
   * never replaces an existing file unless forceOverwrite is set:
   * - "skip" (the default) writes nothing.
   * - "generate" creates the file, and refuses with CLAUDE_MD_EXISTS if one is
   *   already there. The refusal is the exclusive-create flag on the write
   *   itself, so it holds even if an earlier existence check failed.
   * - "merge" appends the Forge section to the file on disk, or creates the
   *   file if there is none. Existing text is kept.
   * In every mode, a CLAUDE.md that is not a regular file (a symlink, a
   * folder) is refused with CLAUDE_MD_NOT_A_FILE, and the writes open with
   * O_NOFOLLOW where the platform has it. A cloned repo can ship CLAUDE.md as
   * a symlink to a file outside the project, such as a shell rc file.
   * PRM-CLX9-20261015-06 item (a).
   */
  async generateClaudeMd(
    projectType: ProjectType,
    option: "generate" | "merge" | "skip" = "skip",
    { forceOverwrite = false }: { forceOverwrite?: boolean } = {},
  ): Promise<Result<void, IntegrationError>> {
    if (option === "skip") {
      return Result.ok(undefined);
    }

    const claudeMdPath = path.join(this.projectRoot, "CLAUDE.md");
    try {
      const safeProjectType = canonicalizeProjectType(projectType);
      const kind = await entryKind(claudeMdPath);
      if (kind === "other") {
        return Result.err(claudeMdNotAFileError());
      }

      if (option === "merge" && kind === "file") {
        const existing =
          (await readInside(this.projectRoot, "CLAUDE.md", { maxBytes: MAX_CLAUDE_MD_BYTES })) ?? "";
        const separator = existing.endsWith("\n\n") ? "" : "\n\n";
        await writeInside(
          this.projectRoot,
          "CLAUDE.md",
          separator + "---\n\n" + generateForgeSection(safeProjectType),
          { mode: "append", maxBytes: MAX_CLAUDE_MD_BYTES },
        );
        return Result.ok(undefined);
      }

      await writeInside(this.projectRoot, "CLAUDE.md", generateCompleteClaude(safeProjectType), {
        mode: forceOverwrite ? "replace" : "create",
        maxBytes: MAX_CLAUDE_MD_BYTES,
      });
      return Result.ok(undefined);
    } catch (error) {
      if (isErrnoCode(error, "EEXIST")) {
        return Result.err(claudeMdExistsError());
      }
      if (error instanceof ContainedPathError && error.isRefusal) {
        return Result.err(containedPathIntegrationError(error));
      }
      return Result.err(
        new IntegrationError(
          `Failed to generate CLAUDE.md: ${error instanceof Error ? error.message : String(error)}`,
          "CLAUDE_MD_ERROR",
        ),
      );
    }
  }

  /**
   * Full initialization workflow
   */
  async initializeProject(
    options: InitOptions,
  ): Promise<Result<InitResult, IntegrationError | ValidationError>> {
    // Validate options
    const validationResult = this.validate(options, InitOptionsSchema);
    if (validationResult.isErr()) {
      return Result.err(validationResult.error);
    }

    const validOptions = validationResult.unwrap();

    try {
      const created: string[] = [];
      let projectType = validOptions.projectType;

      // Step 1: Detect project type if not provided
      if (!projectType) {
        const detectionResult = await this.detectProjectType();
        if (detectionResult.isErr()) {
          return Result.err(detectionResult.error);
        }
        projectType = detectionResult.unwrap().projectType;
      }

      // Refuse before writing anything if CLAUDE.md would be replaced, so a
      // refused init leaves the project as it was.
      const claudeMdOption = validOptions.claudeMdOption ?? "skip";
      const forceOverwrite = validOptions.forceOverwrite === true;
      if (claudeMdOption !== "skip") {
        const kind = await entryKind(path.join(this.projectRoot, "CLAUDE.md"));
        if (kind === "other") {
          return Result.err(claudeMdNotAFileError());
        }
        if (claudeMdOption === "generate" && !forceOverwrite && kind === "file") {
          return Result.err(claudeMdExistsError());
        }
      }

      // Step 2: Scaffold harness
      const scaffoldResult = await this.scaffoldHarness(projectType);
      if (scaffoldResult.isErr()) {
        return Result.err(scaffoldResult.error);
      }
      created.push(...scaffoldResult.unwrap());

      // Step 3: Copy starter agents
      const agentsResult = await this.copyStarterAgents(projectType);
      if (agentsResult.isErr()) {
        return Result.err(agentsResult.error);
      }
      const agentsCopied = agentsResult.unwrap();

      // Step 4: Initialize governance
      const governanceResult = await this.initializeGovernance(
        validOptions.directive,
        validOptions.goals,
      );
      if (governanceResult.isErr()) {
        return Result.err(governanceResult.error);
      }
      created.push(".claude/governance.json");

      // Step 5: Write CLAUDE.md (skipped unless the caller asked for it)
      const claudeMdResult = await this.generateClaudeMd(
        projectType,
        claudeMdOption,
        { forceOverwrite },
      );
      if (claudeMdResult.isErr()) {
        return Result.err(claudeMdResult.error);
      }
      if (claudeMdOption !== "skip") {
        created.push("CLAUDE.md");
      }

      return Result.ok({
        success: true,
        created,
        projectType,
        agentsCopied,
        message: "NXTG-Forge initialized successfully",
      });
    } catch (error) {
      return Result.err(
        new IntegrationError(
          `Initialization failed: ${error instanceof Error ? error.message : String(error)}`,
          "INIT_ERROR",
        ),
      );
    }
  }

  /**
   * Create starter agent template files
   */
  private async createStarterAgentTemplates(): Promise<void> {
    for (const [fileName, template] of AGENT_TEMPLATE_FILES) {
      await writeInside(this.projectRoot, `.claude/forge/agents/${fileName}`, template, {
        maxBytes: MAX_AGENT_BYTES,
      });
    }
  }
}

/**
 * The error init returns when contained-fs refuses a path. A problem with the
 * file itself keeps the per-file code callers already know; a folder on the
 * way that is a symlink, or a path outside the project, is PROJECT_PATH_REFUSED.
 */
function containedPathIntegrationError(error: ContainedPathError): IntegrationError {
  if (!error.isFileProblem) {
    return new IntegrationError(error.message, "PROJECT_PATH_REFUSED");
  }
  const code =
    error.relPath === "CLAUDE.md"
      ? "CLAUDE_MD_NOT_A_FILE"
      : error.relPath.endsWith("governance.json")
        ? "GOVERNANCE_NOT_A_FILE"
        : error.relPath.endsWith("config.yml")
          ? "CONFIG_NOT_A_FILE"
          : "AGENT_NOT_A_FILE";
  return new IntegrationError(error.message, code);
}

function claudeMdExistsError(): IntegrationError {
  return new IntegrationError(
    "CLAUDE.md already exists. Use claudeMdOption \"merge\" to append the Forge section, or set forceOverwrite to replace the file.",
    "CLAUDE_MD_EXISTS",
  );
}

function claudeMdNotAFileError(): IntegrationError {
  return notARegularFileError("CLAUDE.md", "CLAUDE_MD_NOT_A_FILE");
}

function notARegularFileError(fileName: string, code: string): IntegrationError {
  return new IntegrationError(
    `${fileName} is not a regular file (it is a symlink, a folder or similar). forge-ui writes only to a regular ${fileName} in the project folder.`,
    code,
  );
}

function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === code
  );
}

/**
 * What is at the path, without following a symlink: nothing, a regular file,
 * or anything else (symlink, folder, device).
 */
async function entryKind(filePath: string): Promise<"none" | "file" | "other"> {
  try {
    const stat = await fs.lstat(filePath);
    return stat.isFile() ? "file" : "other";
  } catch (error) {
    if (isErrnoCode(error, "ENOENT")) {
      return "none";
    }
    throw error;
  }
}
