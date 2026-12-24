/**
 * First-Run Initialization
 *
 * Ensures users get a fresh, clean experience when they first run NXTG-Forge.
 * This separates PRODUCT files (agents, commands, hooks) from RUNTIME files (vision, state).
 */

import { promises as fs } from "fs";
import * as path from "path";
import { getLogger } from "../utils/logger";
import { ensureDirInside, readInside, relInside, writeInside } from "../services/contained-fs";

const logger = getLogger('init-first-run');

const CLAUDE_DIR = ".claude";
const FORGE_ENABLED_MARKER = path.join(CLAUDE_DIR, "FORGE-ENABLED");
/** Byte cap for a template copied into the project. */
const TEMPLATE_MAX_BYTES = 4 * 1024 * 1024;
/** Byte cap for the FORGE-ENABLED marker. */
const MARKER_MAX_BYTES = 64 * 1024;

/**
 * Every path here is relative to the project folder, which is the current working folder. Writes
 * go through contained-fs: a symlinked folder or a symlinked or hard-linked file is refused, and
 * a path outside the project is refused before anything is written.
 */
function projectRel(filePath: string): string {
  return relInside(process.cwd(), filePath);
}

export async function ensureExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function ensureDir(dirPath: string): Promise<void> {
  try {
    // An existing folder is fine; a missing one is created one level at a time.
    await ensureDirInside(process.cwd(), projectRel(dirPath));
  } catch (error) {
    // First run carries on without this folder; a refused or unwritable one is reported.
    logger.warn(`Could not create ${dirPath}: ${error}`);
  }
}

export async function copyIfNotExists(
  src: string,
  dest: string,
): Promise<boolean> {
  const exists = await ensureExists(dest);
  if (!exists) {
    const root = process.cwd();
    const content = await readInside(root, projectRel(src), { maxBytes: TEMPLATE_MAX_BYTES });
    if (content === null) {
      throw Object.assign(new Error(`ENOENT: ${src} does not exist`), { code: "ENOENT" });
    }
    // "create" never overwrites a file that appeared since the check above.
    await writeInside(root, projectRel(dest), content, { mode: "create", maxBytes: TEMPLATE_MAX_BYTES });
    return true; // File was copied
  }
  return false; // File already existed
}

/**
 * Initialize user environment on first run
 * Creates runtime directories and copies templates to user files
 */
export async function initializeUserEnvironment(): Promise<void> {
  // Check if this is first run
  const isFirstRun = !(await ensureExists(FORGE_ENABLED_MARKER));

  if (!isFirstRun) {
    // Already initialized, nothing to do
    return;
  }

  logger.info("🎉 Welcome to NXTG-Forge! Setting up your environment...\n");

  // 1. Ensure runtime directories exist
  const runtimeDirs = [
    path.join(CLAUDE_DIR, "memory"),
    path.join(CLAUDE_DIR, "checkpoints"),
    path.join(CLAUDE_DIR, "features"),
    path.join(CLAUDE_DIR, "reports"),
    path.join(CLAUDE_DIR, "state"),
  ];

  for (const dir of runtimeDirs) {
    await ensureDir(dir);
  }

  // 2. Copy templates to user files
  const templateCopies: Array<[string, string]> = [
    [
      path.join(CLAUDE_DIR, "VISION.template.md"),
      path.join(CLAUDE_DIR, "VISION.md"),
    ],
    [
      path.join(CLAUDE_DIR, "state.json.template"),
      path.join(CLAUDE_DIR, "forge", "state.json"),
    ],
  ];

  let copiedCount = 0;
  for (const [src, dest] of templateCopies) {
    const srcExists = await ensureExists(src);
    if (srcExists) {
      const wasCopied = await copyIfNotExists(src, dest);
      if (wasCopied) {
        copiedCount++;
        logger.info(`  ✓ Created ${path.relative(process.cwd(), dest)}`);
      }
    }
  }

  // 3. Create marker file
  await writeInside(
    process.cwd(),
    projectRel(FORGE_ENABLED_MARKER),
    JSON.stringify(
      {
        initialized: new Date().toISOString(),
        version: "3.0.0",
      },
      null,
      2,
    ),
    { mode: "replace", maxBytes: MARKER_MAX_BYTES },
  );

  logger.info("\n✨ NXTG-Forge initialized successfully!");
  logger.info("  • Runtime directories created");
  logger.info(`  • ${copiedCount} template file(s) copied`);
  logger.info("  • Ready to capture your vision!\n");
}

/**
 * Check if the environment has been initialized
 */
export async function isInitialized(): Promise<boolean> {
  return ensureExists(FORGE_ENABLED_MARKER);
}

/**
 * Get initialization info
 */
export async function getInitializationInfo(): Promise<{
  initialized: string;
  version: string;
} | null> {
  try {
    const content = await readInside(process.cwd(), projectRel(FORGE_ENABLED_MARKER), { maxBytes: MARKER_MAX_BYTES });
    return content === null ? null : JSON.parse(content);
  } catch {
    return null;
  }
}
