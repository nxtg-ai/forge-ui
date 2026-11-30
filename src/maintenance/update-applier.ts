/**
 * Update Applier
 *
 * Applies approved updates to agent specs and skill files.
 * Handles backup, validation, and rollback.
 */

import * as path from 'path';
import * as crypto from 'crypto';
import { LearningDatabase, SkillUpdateRecord } from './learning-database';
import { getLogger } from '../utils/logger';
import { readInside, relInside, removeInside, writeInside } from '../services/contained-fs';

const logger = getLogger('update-applier');

/** Byte cap for reading and writing a skill file or a backup. */
const FILE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * A proposed skill update
 */
export interface SkillUpdate {
  /** Path to the skill file */
  skillFile: string;
  /** Section to modify */
  section: string;
  /** Type of change */
  change: 'add' | 'modify' | 'remove' | 'append';
  /** New content */
  content: string;
  /** Reason for the change */
  reason: string;
  /** Confidence in the change (0-1) */
  confidence: number;
  /** Supporting evidence (task IDs, etc.) */
  supportingEvidence?: string[];
}

/**
 * Backup record
 */
interface BackupRecord {
  id: string;
  originalPath: string;
  backupPath: string;
  updateId: string;
  createdAt: Date;
  content: string;
}

/**
 * Result of applying updates
 */
interface ApplyResult {
  applied: number;
  queued: number;
  failed: number;
  errors: string[];
}

/**
 * Applies skill updates with backup and rollback support
 */
export class UpdateApplier {
  private database: LearningDatabase;
  private autoApplyThreshold: number;
  private backupDir: string;
  /** The project folder. Skill files and backups are written only inside it. */
  private root: string;
  private backups: Map<string, BackupRecord>;

  /**
   * @param backupDir Resolved against root; must be inside it.
   * @param root The project folder, by default the current working folder. A skill file or
   *   backup outside it, behind a symlinked folder, or itself a link is refused.
   */
  constructor(
    database: LearningDatabase,
    autoApplyThreshold: number = 0.7,
    backupDir: string = '.forge/backups',
    root: string = process.cwd()
  ) {
    this.database = database;
    this.autoApplyThreshold = autoApplyThreshold;
    this.root = path.resolve(root);
    this.backupDir = path.resolve(this.root, backupDir);
    this.backups = new Map();
  }

  /**
   * Apply all pending updates that meet the confidence threshold
   */
  async applyPendingUpdates(): Promise<ApplyResult> {
    const result: ApplyResult = {
      applied: 0,
      queued: 0,
      failed: 0,
      errors: [],
    };

    const pendingUpdates = await this.database.getPendingUpdates();

    for (const update of pendingUpdates) {
      if (update.confidence >= this.autoApplyThreshold) {
        try {
          await this.applyUpdate(update);
          result.applied++;
        } catch (error) {
          result.failed++;
          result.errors.push(`${update.id}: ${error}`);
        }
      } else {
        // Queue for human review
        result.queued++;
      }
    }

    return result;
  }

  /**
   * Apply a single update
   */
  async applyUpdate(update: SkillUpdateRecord): Promise<void> {
    const filePath = path.resolve(this.root, update.skillFile);
    // Refuse a skill file outside the project before anything is backed up.
    const fileRel = relInside(this.root, filePath);

    // Create backup
    const backupId = await this.createBackup(filePath, update.id);

    try {
      // Read current content; a missing file starts fresh
      const content = (await readInside(this.root, fileRel, { maxBytes: FILE_MAX_BYTES })) ?? '';

      // Apply the change
      const newContent = this.applyChange(content, update);

      // Validate the new content
      this.validateContent(filePath, newContent);

      // Write the updated content (missing parent folders are created inside the project)
      await writeInside(this.root, fileRel, newContent, { mode: 'replace', maxBytes: FILE_MAX_BYTES });

      // Mark as applied
      await this.database.markUpdateApplied(update.id);

      logger.info(`[UpdateApplier] Applied update ${update.id} to ${update.skillFile}`);
    } catch (error) {
      // Rollback on failure
      await this.rollback(backupId);
      throw error;
    }
  }

  /**
   * Create a backup of a file
   */
  async createBackup(filePath: string, updateId: string): Promise<string> {
    const backupId = `backup-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

    const fileRel = relInside(this.root, filePath);
    const backupRel = relInside(this.root, this.backupDir);

    // A missing file is backed up as empty content
    const content = (await readInside(this.root, fileRel, { maxBytes: FILE_MAX_BYTES })) ?? '';

    const backupName = `${path.basename(filePath)}.${backupId}`;
    const backupPath = path.join(this.backupDir, backupName);

    // The backup folder is created inside the project; a new backup never overwrites a file
    await writeInside(this.root, `${backupRel}/${backupName}`, content, {
      mode: 'create',
      maxBytes: FILE_MAX_BYTES,
    });

    const record: BackupRecord = {
      id: backupId,
      originalPath: filePath,
      backupPath,
      updateId,
      createdAt: new Date(),
      content,
    };

    this.backups.set(backupId, record);

    return backupId;
  }

  /**
   * Rollback a file to its backup
   */
  async rollback(backupId: string): Promise<void> {
    const backup = this.backups.get(backupId);
    if (!backup) {
      throw new Error(`Backup ${backupId} not found`);
    }

    // Restore original content
    await writeInside(this.root, relInside(this.root, backup.originalPath), backup.content, {
      mode: 'replace',
      maxBytes: FILE_MAX_BYTES,
    });

    // Mark update as rolled back
    await this.database.markUpdateRolledBack(backup.updateId);

    logger.info(`[UpdateApplier] Rolled back ${backup.originalPath} to backup ${backupId}`);
  }

  /**
   * Rollback by update ID
   */
  async rollbackUpdate(updateId: string): Promise<void> {
    const backup = Array.from(this.backups.values()).find(b => b.updateId === updateId);
    if (!backup) {
      throw new Error(`No backup found for update ${updateId}`);
    }

    await this.rollback(backup.id);
  }

  /**
   * Queue an update for review (below threshold)
   */
  async queueForReview(update: SkillUpdate): Promise<string> {
    return this.database.queueSkillUpdate({
      skillFile: update.skillFile,
      changeType: update.change,
      content: update.content,
      reason: update.reason,
      confidence: update.confidence,
    });
  }

  /**
   * Manually approve and apply an update
   */
  async approveAndApply(updateId: string): Promise<void> {
    const updates = await this.database.getPendingUpdates();
    const update = updates.find(u => u.id === updateId);

    if (!update) {
      throw new Error(`Update ${updateId} not found or already processed`);
    }

    await this.applyUpdate(update);
  }

  /**
   * Reject an update
   */
  async rejectUpdate(updateId: string): Promise<void> {
    await this.database.markUpdateRejected(updateId);
  }

  /**
   * Get all backups
   */
  getBackups(): BackupRecord[] {
    return Array.from(this.backups.values());
  }

  /**
   * Clean old backups (older than specified days)
   */
  async cleanOldBackups(maxAgeDays: number = 30): Promise<number> {
    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
    let cleaned = 0;

    for (const [id, backup] of this.backups) {
      if (backup.createdAt.getTime() < cutoff) {
        try {
          // false when the file is already gone, which is not counted as cleaned
          const removed = await removeInside(this.root, relInside(this.root, backup.backupPath));
          this.backups.delete(id);
          if (removed) cleaned++;
        } catch (error) {
          logger.warn(`[UpdateApplier] Could not remove backup ${backup.backupPath}: ${error}`);
          this.backups.delete(id);
        }
      }
    }

    return cleaned;
  }

  // ============================================================
  // PRIVATE METHODS
  // ============================================================

  /**
   * Apply a change to content
   */
  private applyChange(content: string, update: SkillUpdateRecord): string {
    switch (update.changeType) {
      case 'append':
        return content + '\n\n' + update.content;

      case 'add':
        // Add at the end of a section or file
        return content + '\n\n' + update.content;

      case 'modify':
        // This would need more sophisticated matching
        // For now, just append with a note
        return content + '\n\n' + `<!-- Modified: ${update.reason} -->\n` + update.content;

      case 'remove':
        // Remove matching content
        return content.replace(update.content, '');

      default:
        throw new Error(`Unknown change type: ${update.changeType}`);
    }
  }

  /**
   * Validate content before writing
   */
  private validateContent(filePath: string, content: string): void {
    const ext = path.extname(filePath);

    // Basic validation based on file type
    if (ext === '.json') {
      try {
        JSON.parse(content);
      } catch (error) {
        throw new Error(`Invalid JSON: ${error}`);
      }
    }

    if (ext === '.md' || ext === '.markdown') {
      // Check for basic markdown structure
      if (content.length > 0 && !content.includes('#') && !content.includes('-')) {
        logger.warn(`[UpdateApplier] Warning: ${filePath} may not be valid markdown`);
      }
    }

    if (ext === '.yaml' || ext === '.yml') {
      // Basic YAML validation (check for proper structure)
      if (content.includes('\t')) {
        throw new Error('YAML files should not contain tabs');
      }
    }

    // Check for common issues
    if (content.includes('<<<<<<') || content.includes('>>>>>>')) {
      throw new Error('Content contains merge conflict markers');
    }
  }
}

/**
 * Create a skill update proposal from a learning
 */
export function createUpdateProposal(
  skillFile: string,
  learning: {
    context: string;
    action: string;
    outcome: 'success' | 'failure';
    confidence: number;
  }
): SkillUpdate {
  let content: string;
  let reason: string;

  if (learning.outcome === 'success') {
    content = `### ${learning.context}\n${learning.action}\n`;
    reason = `Learned successful pattern: ${learning.context}`;
  } else {
    content = `### Avoid: ${learning.context}\n**Do not:** ${learning.action}\n`;
    reason = `Learned from failure: ${learning.context}`;
  }

  return {
    skillFile,
    section: 'Learned Patterns',
    change: 'append',
    content,
    reason,
    confidence: learning.confidence,
  };
}
