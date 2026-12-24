/**
 * Command Routes - Forge command execution endpoints
 *
 * Routes:
 * - GET /history - Command execution history
 * - POST /suggestions - Get command suggestions based on context
 * - GET / - List available commands
 * - POST /execute - Execute a command from the whitelist
 */

import express from "express";
import type { RouteContext } from "../route-context";
import { rateLimit, writeLimiter } from "../middleware";
import { captureException } from "../../monitoring/sentry";
import { getLogger } from "../../utils/logger";
import { npmOutdated } from "../../services/npm-outdated";
import { projectGit } from "../../services/project-git";
import { StatusService } from "../../services/status-service";
import { installedToolEnv, toolEnv } from "../../services/tool-env";

const logger = getLogger("routes:commands");

/** Extract output from execSync errors (which include stdout/stderr/message) */
function getExecOutput(error: unknown): string {
  if (error && typeof error === "object") {
    const e = error as { stdout?: string; stderr?: string; message?: string };
    return e.stdout || e.stderr || e.message || "Unknown error";
  }
  return String(error);
}

/** The end of a long output. Not "| tail" in the command: then a failed run would count as passed. */
function lastLines(output: string, count: number): string {
  return output.trimEnd().split("\n").slice(-count).join("\n");
}

/** The environment for a tool of the project. Only one that is installed: nothing is fetched for a command. */
function envFor(root: string, name: string): NodeJS.ProcessEnv {
  const env = installedToolEnv(root, name);
  if (!env) throw new Error(`${name} is not installed in this project.`);
  return env;
}

export function createCommandRoutes(ctx: RouteContext): express.Router {
  const router = express.Router();

  // ============= Command History =============

  router.get("/history", async (req, res) => {
    try {
      const history = await ctx.orchestrator.getCommandHistory();
      res.json({
        success: true,
        data: history,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // ============= Command Suggestions =============

  router.post("/suggestions", async (req, res) => {
    try {
      const { context } = req.body;
      const suggestions = await ctx.orchestrator.getCommandSuggestions(context);
      res.json({
        success: true,
        data: suggestions,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // ============= Available Commands List =============

  router.get("/", async (req, res) => {
    try {
      // Import the forge commands registry
      const { FORGE_COMMANDS } = await import("../../config/forge-commands");

      // Transform to UI-compatible format
      const commands = FORGE_COMMANDS.map((cmd) => ({
        id: cmd.id,
        name: cmd.name,
        description: cmd.description,
        category: cmd.category,
        hotkey: cmd.hotkey,
        requiresConfirmation: cmd.requiresConfirmation,
        severity: cmd.severity,
        // The client resolves the icon component from this name
        iconName: cmd.iconName,
      }));

      res.json({
        success: true,
        data: commands,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      });
    }
  });

  // ============= Command Execution Endpoint =============

  // Whitelist of commands that can be executed from the UI
  const EXECUTABLE_COMMANDS: Record<
    string,
    () => Promise<{ success: boolean; output: string; data?: unknown }>
  > = {
    "frg-status": async () => {
      const result = await ctx.statusService.getStatus();
      if (result.isErr()) {
        return { success: false, output: result.error.message };
      }
      const status = result.unwrap();
      const cliOutput = StatusService.formatForCLI(status);
      return { success: true, output: cliOutput, data: status };
    },

    "frg-test": async () => {
      const { execSync } = await import("child_process");
      try {
        const output = execSync("vitest run --reporter=verbose 2>&1", {
          cwd: ctx.projectRoot,
          env: envFor(ctx.projectRoot, "vitest"),
          timeout: 120000,
          encoding: "utf-8",
          maxBuffer: 1024 * 1024 * 5,
        });
        const passMatch = output.match(/(\d+) passed/);
        const failMatch = output.match(/(\d+) failed/);
        const passed = passMatch ? parseInt(passMatch[1]) : 0;
        const failed = failMatch ? parseInt(failMatch[1]) : 0;
        return {
          success: failed === 0,
          output,
          data: { passed, failed, total: passed + failed },
        };
      } catch (error: unknown) {
        const output = getExecOutput(error);
        const failMatch = output.match(/(\d+) failed/);
        const passMatch = output.match(/(\d+) passed/);
        return {
          success: false,
          output,
          data: {
            passed: passMatch ? parseInt(passMatch[1]) : 0,
            failed: failMatch ? parseInt(failMatch[1]) : 0,
          },
        };
      }
    },

    "frg-deploy": async () => {
      const { execSync } = await import("child_process");
      // Pre-flight: type check
      try {
        execSync("tsc --noEmit 2>&1", {
          cwd: ctx.projectRoot,
          env: envFor(ctx.projectRoot, "tsc"),
          timeout: 60000,
          encoding: "utf-8",
        });
      } catch (error: unknown) {
        return {
          success: false,
          output: `Pre-flight failed: TypeScript errors\n${getExecOutput(error)}`,
        };
      }
      // Build
      try {
        const output = execSync("vite build 2>&1", {
          cwd: ctx.projectRoot,
          env: envFor(ctx.projectRoot, "vite"),
          timeout: 60000,
          encoding: "utf-8",
        });
        return { success: true, output, data: { stage: "build-complete" } };
      } catch (error: unknown) {
        return {
          success: false,
          output: `Build failed:\n${getExecOutput(error)}`,
        };
      }
    },

    "frg-feature": async () => {
      return {
        success: true,
        output:
          "Feature creation requires the Infinity Terminal.\nNavigate to the Terminal page and use: /frg-feature <name>",
        data: { redirect: "/terminal" },
      };
    },

    "frg-gap-analysis": async () => {
      const { execSync } = await import("child_process");
      const lines: string[] = [];

      // Test coverage
      try {
        const testOutput = execSync(
          "vitest run --reporter=verbose 2>&1",
          {
            cwd: ctx.projectRoot,
            env: envFor(ctx.projectRoot, "vitest"),
            timeout: 120000,
            encoding: "utf-8",
            maxBuffer: 1024 * 1024 * 5,
          },
        );
        lines.push("## Test Coverage\n" + lastLines(testOutput, 5));
      } catch (error: unknown) {
        // With an exit code the tests ran and did not pass; the report goes on and says so.
        const ran = typeof (error as { status?: unknown } | null)?.status === "number";
        lines.push(`## Test Coverage\n${ran ? "Tests failed" : "Failed to run tests"}\n${lastLines(getExecOutput(error), 5)}`);
      }

      // Doc coverage
      try {
        const srcFiles = execSync(
          "find src -name '*.ts' -o -name '*.tsx' | grep -v test | grep -v __tests__ | wc -l",
          {
            cwd: ctx.projectRoot,
            timeout: 10000,
            encoding: "utf-8",
          },
        ).trim();
        const docFiles = execSync("find docs -name '*.md' 2>/dev/null | wc -l", {
          cwd: ctx.projectRoot,
          timeout: 10000,
          encoding: "utf-8",
        }).trim();
        lines.push(
          `## Documentation\nSource files: ${srcFiles}\nDoc files: ${docFiles}`,
        );
      } catch {
        lines.push("## Documentation\nFailed to analyze");
      }

      return { success: true, output: lines.join("\n\n") };
    },

    // ============= Git Commands =============

    "git-status": async () => {
      const git = (command: Parameters<typeof projectGit>[1], ...args: string[]) => projectGit(ctx.projectRoot, command, ...args);
      try {
        const branch = (await git("branch", "--show-current")).trim();
        const status = (await git("status", "--short")).trim();
        const log = (await git("log", "--oneline", "-5")).trim();
        const ahead = (await git("rev-list", "--count", "@{u}..HEAD").catch(() => "no upstream")).trim();

        const lines = [
          `Branch: ${branch}`,
          `Ahead of remote: ${ahead} commits`,
          "",
          "--- Changed Files ---",
          status || "(working tree clean)",
          "",
          "--- Recent Commits ---",
          log,
        ];
        return {
          success: true,
          output: lines.join("\n"),
          data: { branch, changedFiles: status.split("\n").filter(Boolean).length },
        };
      } catch (error: unknown) {
        return { success: false, output: getExecOutput(error) };
      }
    },

    "git-diff": async () => {
      try {
        const staged = (await projectGit(ctx.projectRoot, "diff", "--cached", "--stat")).trim();
        const unstaged = (await projectGit(ctx.projectRoot, "diff", "--stat")).trim();
        const lines = [
          "--- Staged Changes ---",
          staged || "(nothing staged)",
          "",
          "--- Unstaged Changes ---",
          unstaged || "(no unstaged changes)",
        ];
        return { success: true, output: lines.join("\n") };
      } catch (error: unknown) {
        return { success: false, output: getExecOutput(error) };
      }
    },

    "git-log": async () => {
      try {
        const output = await projectGit(ctx.projectRoot, "log", "--oneline", "--graph", "--decorate", "-20");
        return { success: true, output };
      } catch (error: unknown) {
        return { success: false, output: getExecOutput(error) };
      }
    },

    // ============= Analyze Commands =============

    "analyze-types": async () => {
      const { execSync } = await import("child_process");
      try {
        execSync("tsc --noEmit 2>&1", {
          cwd: ctx.projectRoot,
          env: envFor(ctx.projectRoot, "tsc"),
          timeout: 60000,
          encoding: "utf-8",
        });
        return { success: true, output: "TypeScript: 0 errors. All types check out." };
      } catch (error: unknown) {
        const output = getExecOutput(error);
        const errorCount = (output.match(/error TS/g) || []).length;
        return {
          success: false,
          output: `TypeScript: ${errorCount} error(s) found\n\n${output}`,
          data: { errorCount },
        };
      }
    },

    "analyze-lint": async () => {
      const { execSync } = await import("child_process");
      try {
        const output = execSync("eslint src --ext .ts,.tsx --format stylish 2>&1", {
          cwd: ctx.projectRoot,
          env: envFor(ctx.projectRoot, "eslint"),
          timeout: 60000,
          encoding: "utf-8",
          maxBuffer: 1024 * 1024 * 5,
        });
        return { success: true, output: output || "ESLint: No issues found." };
      } catch (error: unknown) {
        const output = getExecOutput(error);
        return { success: false, output };
      }
    },

    "analyze-deps": async () => {
      try {
        const { outdated, notChecked } = await npmOutdated(ctx.projectRoot);
        const entries = Object.entries(outdated);
        const rest = notChecked.length > 0 ? `\n\nNot checked, not from your registry: ${notChecked.join(", ")}` : "";
        if (entries.length === 0) {
          return { success: true, output: (rest ? "All checked dependencies are up to date." : "All dependencies are up to date.") + rest };
        }
        const lines = entries.map(
          ([pkg, dep]) => `${pkg}: ${dep.current ?? "not installed"} → ${dep.latest} (wanted: ${dep.wanted})`,
        );
        return {
          success: true,
          output: `${entries.length} outdated package(s):\n\n${lines.join("\n")}${rest}`,
          data: { outdatedCount: entries.length },
        };
      } catch (error: unknown) {
        return { success: false, output: getExecOutput(error) };
      }
    },

    "analyze-bundle": async () => {
      const { execSync } = await import("child_process");
      try {
        const output = execSync("vite build --mode production 2>&1", {
          cwd: ctx.projectRoot,
          env: envFor(ctx.projectRoot, "vite"),
          timeout: 120000,
          encoding: "utf-8",
          maxBuffer: 1024 * 1024 * 5,
        });
        return { success: true, output: lastLines(output, 30) };
      } catch (error: unknown) {
        return { success: false, output: lastLines(getExecOutput(error), 30) };
      }
    },

    // ============= Test Variants =============

    "test-coverage": async () => {
      const { execSync } = await import("child_process");
      try {
        const output = execSync(
          "vitest run --coverage --reporter=verbose 2>&1",
          {
            cwd: ctx.projectRoot,
            env: envFor(ctx.projectRoot, "vitest"),
            timeout: 180000,
            encoding: "utf-8",
            maxBuffer: 1024 * 1024 * 5,
          },
        );
        return { success: true, output: lastLines(output, 40) };
      } catch (error: unknown) {
        return { success: false, output: lastLines(getExecOutput(error), 40) };
      }
    },

    // ============= Info Commands =============

    "system-info": async () => {
      const { execSync } = await import("child_process");
      const os = await import("os");
      try {
        const nodeVersion = process.version;
        const npmVersion = execSync("npm --version 2>&1", { encoding: "utf-8", env: toolEnv(ctx.projectRoot) }).trim();
        const gitVersion = execSync("git --version 2>&1", { encoding: "utf-8", env: toolEnv(ctx.projectRoot) }).trim();
        const platform = `${os.platform()} ${os.release()}`;
        const memory = `${Math.round(os.totalmem() / 1024 / 1024 / 1024)}GB total, ${Math.round(os.freemem() / 1024 / 1024 / 1024)}GB free`;
        const cpus = `${os.cpus().length} cores (${os.cpus()[0]?.model || "unknown"})`;
        const uptime = `${Math.round(os.uptime() / 3600)}h`;
        const diskUsage = execSync("df -h . 2>&1 | tail -1", {
          cwd: ctx.projectRoot,
          encoding: "utf-8",
        }).trim();

        const lines = [
          "--- Runtime ---",
          `Node.js:  ${nodeVersion}`,
          `npm:      ${npmVersion}`,
          `Git:      ${gitVersion}`,
          "",
          "--- System ---",
          `Platform: ${platform}`,
          `Memory:   ${memory}`,
          `CPUs:     ${cpus}`,
          `Uptime:   ${uptime}`,
          `Disk:     ${diskUsage}`,
        ];
        return { success: true, output: lines.join("\n") };
      } catch (error: unknown) {
        return { success: false, output: getExecOutput(error) };
      }
    },
  };

  router.post("/execute", rateLimit(writeLimiter), async (req, res) => {
    try {
      const { command } = req.body;

      if (!command || typeof command !== "string") {
        return res.status(400).json({
          success: false,
          error: "Missing command ID",
          timestamp: new Date().toISOString(),
        });
      }

      const handler = EXECUTABLE_COMMANDS[command];
      if (!handler) {
        return res.status(404).json({
          success: false,
          error: `Unknown command: ${command}. Available: ${Object.keys(EXECUTABLE_COMMANDS).join(", ")}`,
          timestamp: new Date().toISOString(),
        });
      }

      // Broadcast that command is starting
      ctx.broadcast("command.started", {
        command,
        startedAt: new Date().toISOString(),
      });

      const result = await handler();

      // Broadcast result
      ctx.broadcast(result.success ? "command.completed" : "command.failed", {
        command,
        success: result.success,
        completedAt: new Date().toISOString(),
      });

      res.json({
        success: result.success,
        data: {
          command,
          output: result.output,
          ...(result.data || {}),
        },
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      captureException(error instanceof Error ? error : String(error));
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Command execution failed",
        timestamp: new Date().toISOString(),
      });
    }
  });

  return router;
}
