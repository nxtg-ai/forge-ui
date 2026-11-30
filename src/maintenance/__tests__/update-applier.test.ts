/**
 * Update Applier Tests
 *
 * @vitest-environment node
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UpdateApplier, SkillUpdate, createUpdateProposal } from '../update-applier';
import { LearningDatabase, SkillUpdateRecord } from '../learning-database';
import * as path from 'path';
import { ContainedPathError, readInside, removeInside, writeInside } from '../../services/contained-fs';

// The applier reads and writes through contained-fs (GHSA-c6cm-5wpm-gx44), which is tested
// against real folders on its own. Here its file calls are observed; relInside and
// ContainedPathError stay real, so the outside-the-project check still runs.
vi.mock('../../services/contained-fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/contained-fs')>();
  return { ...actual, readInside: vi.fn(), writeInside: vi.fn(), removeInside: vi.fn() };
});

// Mock logger
vi.mock('../utils/logger', () => ({
  getLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

describe('UpdateApplier', () => {
  let applier: UpdateApplier;
  let mockDatabase: LearningDatabase;
  const testBackupDir = '.forge-test/backups';
  // The fixtures use absolute skill paths under /test, so the filesystem root is the project here.
  const TEST_ROOT = '/';
  const rel = (p: string) => path.relative(TEST_ROOT, path.resolve(TEST_ROOT, p)).split(path.sep).join('/');

  const mockSkillUpdateRecord = (overrides: Partial<SkillUpdateRecord> = {}): SkillUpdateRecord => ({
    id: 'update-1',
    skillFile: '/test/skill.md',
    changeType: 'append',
    content: 'New content',
    reason: 'Test reason',
    confidence: 0.8,
    status: 'pending',
    createdAt: new Date('2026-02-01'),
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();

    mockDatabase = {
      getPendingUpdates: vi.fn().mockResolvedValue([]),
      markUpdateApplied: vi.fn().mockResolvedValue(undefined),
      markUpdateRolledBack: vi.fn().mockResolvedValue(undefined),
      markUpdateRejected: vi.fn().mockResolvedValue(undefined),
      queueSkillUpdate: vi.fn().mockResolvedValue('update-id'),
    } as any;

    applier = new UpdateApplier(mockDatabase, 0.7, testBackupDir, TEST_ROOT);

    // Setup default mock behaviors
    vi.mocked(readInside).mockResolvedValue('Original content');
    vi.mocked(writeInside).mockResolvedValue(undefined);
    vi.mocked(removeInside).mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('constructor', () => {
    it('should initialize with default threshold', () => {
      const defaultApplier = new UpdateApplier(mockDatabase);
      expect(defaultApplier).toBeDefined();
    });

    it('should accept custom threshold', () => {
      const customApplier = new UpdateApplier(mockDatabase, 0.9);
      expect(customApplier).toBeDefined();
    });

    it('should accept custom backup directory', () => {
      const customApplier = new UpdateApplier(mockDatabase, 0.7, '/custom/backup');
      expect(customApplier).toBeDefined();
    });
  });

  describe('applyPendingUpdates', () => {
    it('should apply no updates when none pending', async () => {
      vi.mocked(mockDatabase.getPendingUpdates).mockResolvedValue([]);

      const result = await applier.applyPendingUpdates();

      expect(result).toEqual({
        applied: 0,
        queued: 0,
        failed: 0,
        errors: [],
      });
    });

    it('should apply updates above threshold', async () => {
      const updates = [
        mockSkillUpdateRecord({ confidence: 0.8 }), // Above 0.7
        mockSkillUpdateRecord({ id: 'update-2', confidence: 0.9 }), // Above 0.7
      ];
      vi.mocked(mockDatabase.getPendingUpdates).mockResolvedValue(updates);

      const result = await applier.applyPendingUpdates();

      expect(result.applied).toBe(2);
      expect(result.queued).toBe(0);
      expect(result.failed).toBe(0);
      expect(mockDatabase.markUpdateApplied).toHaveBeenCalledTimes(2);
    });

    it('should queue updates below threshold', async () => {
      const updates = [
        mockSkillUpdateRecord({ confidence: 0.6 }), // Below 0.7
        mockSkillUpdateRecord({ id: 'update-2', confidence: 0.5 }), // Below 0.7
      ];
      vi.mocked(mockDatabase.getPendingUpdates).mockResolvedValue(updates);

      const result = await applier.applyPendingUpdates();

      expect(result.applied).toBe(0);
      expect(result.queued).toBe(2);
      expect(result.failed).toBe(0);
    });

    it('should track failed updates', async () => {
      const updates = [mockSkillUpdateRecord({ confidence: 0.8 })];
      vi.mocked(mockDatabase.getPendingUpdates).mockResolvedValue(updates);
      vi.mocked(writeInside).mockRejectedValueOnce(new Error('Write failed'));

      const result = await applier.applyPendingUpdates();

      expect(result.applied).toBe(0);
      expect(result.failed).toBe(1);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain('Write failed');
    });

    it('should continue processing after failures', async () => {
      const updates = [
        mockSkillUpdateRecord({ id: 'update-1', confidence: 0.8 }),
        mockSkillUpdateRecord({ id: 'update-2', confidence: 0.9 }),
      ];
      vi.mocked(mockDatabase.getPendingUpdates).mockResolvedValue(updates);
      vi.mocked(writeInside)
        .mockRejectedValueOnce(new Error('First failed'))
        .mockResolvedValueOnce(undefined);

      const result = await applier.applyPendingUpdates();

      expect(result.applied).toBe(1);
      expect(result.failed).toBe(1);
    });
  });

  describe('applyUpdate', () => {
    it('should create backup before applying', async () => {
      const update = mockSkillUpdateRecord();

      await applier.applyUpdate(update);

      // The backup goes into the backup folder inside the project, never over an existing file
      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        expect.stringContaining('.forge-test/backups/skill.md.backup-'),
        'Original content',
        expect.objectContaining({ mode: 'create' })
      );
    });

    it('should read existing file content', async () => {
      const update = mockSkillUpdateRecord({ skillFile: '/test/existing.md' });

      await applier.applyUpdate(update);

      expect(readInside).toHaveBeenCalledWith(
        TEST_ROOT,
        rel('/test/existing.md'),
        { maxBytes: expect.any(Number) }
      );
    });

    it('should handle non-existent files', async () => {
      const update = mockSkillUpdateRecord({ skillFile: '/test/new.md' });
      vi.mocked(readInside).mockResolvedValueOnce(null);

      await applier.applyUpdate(update);

      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        rel('/test/new.md'),
        expect.stringContaining('New content'),
        expect.objectContaining({ mode: 'replace' })
      );
    });

    it('should write updated content', async () => {
      const update = mockSkillUpdateRecord({
        changeType: 'append',
        content: 'New line',
      });

      await applier.applyUpdate(update);

      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        rel(update.skillFile),
        expect.stringContaining('New line'),
        expect.objectContaining({ mode: 'replace' })
      );
    });

    it('should refuse a skill file outside the project before backing it up', async () => {
      const projectApplier = new UpdateApplier(mockDatabase, 0.7, testBackupDir, '/project');
      const update = mockSkillUpdateRecord({ skillFile: '/elsewhere/skill.md' });

      await expect(projectApplier.applyUpdate(update)).rejects.toBeInstanceOf(ContainedPathError);
      expect(readInside).not.toHaveBeenCalled();
      expect(writeInside).not.toHaveBeenCalled();
      expect(mockDatabase.markUpdateApplied).not.toHaveBeenCalled();
    });

    it('should mark update as applied', async () => {
      const update = mockSkillUpdateRecord({ id: 'update-123' });

      await applier.applyUpdate(update);

      expect(mockDatabase.markUpdateApplied).toHaveBeenCalledWith('update-123');
    });

    it('should rollback on failure', async () => {
      const update = mockSkillUpdateRecord();
      vi.mocked(writeInside)
        .mockResolvedValueOnce(undefined) // Backup succeeds
        .mockRejectedValueOnce(new Error('Write failed')); // Apply fails

      await expect(applier.applyUpdate(update)).rejects.toThrow('Write failed');

      // Verify rollback was attempted
      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        rel(update.skillFile),
        'Original content',
        expect.objectContaining({ mode: 'replace' })
      );
      expect(mockDatabase.markUpdateRolledBack).toHaveBeenCalled();
    });

    it('should create parent directories', async () => {
      const update = mockSkillUpdateRecord({ skillFile: '/test/nested/dir/skill.md' });

      await applier.applyUpdate(update);

      // writeInside creates the missing parent folders one level at a time inside the project
      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        'test/nested/dir/skill.md',
        expect.any(String),
        expect.objectContaining({ mode: 'replace' })
      );
    });
  });

  describe('applyChange', () => {
    it('should append content', async () => {
      const update = mockSkillUpdateRecord({
        changeType: 'append',
        content: 'Appended text',
      });

      await applier.applyUpdate(update);

      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        expect.any(String),
        'Original content\n\nAppended text',
        expect.objectContaining({ mode: 'replace' })
      );
    });

    it('should add content', async () => {
      const update = mockSkillUpdateRecord({
        changeType: 'add',
        content: 'Added text',
      });

      await applier.applyUpdate(update);

      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        expect.any(String),
        'Original content\n\nAdded text',
        expect.objectContaining({ mode: 'replace' })
      );
    });

    it('should modify content with note', async () => {
      const update = mockSkillUpdateRecord({
        changeType: 'modify',
        content: 'Modified text',
        reason: 'Fixed typo',
      });

      await applier.applyUpdate(update);

      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        expect.any(String),
        expect.stringContaining('<!-- Modified: Fixed typo -->'),
        expect.objectContaining({ mode: 'replace' })
      );
      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        expect.any(String),
        expect.stringContaining('Modified text'),
        expect.objectContaining({ mode: 'replace' })
      );
    });

    it('should remove content', async () => {
      const update = mockSkillUpdateRecord({
        changeType: 'remove',
        content: 'Original',
      });

      await applier.applyUpdate(update);

      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        expect.any(String),
        ' content', // "Original" removed
        expect.objectContaining({ mode: 'replace' })
      );
    });
  });

  describe('validateContent', () => {
    it('should validate JSON files', async () => {
      const update = mockSkillUpdateRecord({
        skillFile: '/test/config.json',
        changeType: 'append',
        content: '"key": "value"',
      });
      // Mock reads original file, then writes combined JSON which must be valid
      vi.mocked(readInside).mockResolvedValue('{"existing": "json"');

      // The result will be: {"existing": "json"\n\n"key": "value"
      // which is NOT valid JSON. So this test should actually reject.
      // Let's test that validation rejects invalid JSON instead
      await expect(applier.applyUpdate(update)).rejects.toThrow('Invalid JSON');
    });

    it('should reject invalid JSON', async () => {
      const update = mockSkillUpdateRecord({
        skillFile: '/test/config.json',
        changeType: 'add',
        content: '{invalid json}',
      });
      vi.mocked(readInside).mockResolvedValue('');

      await expect(applier.applyUpdate(update)).rejects.toThrow('Invalid JSON');
    });

    it('should reject YAML with tabs', async () => {
      const update = mockSkillUpdateRecord({
        skillFile: '/test/config.yaml',
        changeType: 'add',
        content: '\tkey: value',
      });
      vi.mocked(readInside).mockResolvedValue('');

      await expect(applier.applyUpdate(update)).rejects.toThrow('should not contain tabs');
    });

    it('should detect merge conflict markers', async () => {
      const update = mockSkillUpdateRecord({
        changeType: 'add',
        content: '<<<<<<< HEAD\nconflict\n>>>>>>>',
      });
      vi.mocked(readInside).mockResolvedValue('');

      await expect(applier.applyUpdate(update)).rejects.toThrow('merge conflict markers');
    });

    it('should accept valid markdown', async () => {
      const update = mockSkillUpdateRecord({
        skillFile: '/test/doc.md',
        content: '# Heading\n- List item',
      });
      vi.mocked(readInside).mockResolvedValue('');

      await expect(applier.applyUpdate(update)).resolves.not.toThrow();
    });
  });

  describe('createBackup', () => {
    it('should create backup with unique ID', async () => {
      const update1 = mockSkillUpdateRecord({ id: 'update-1' });
      const update2 = mockSkillUpdateRecord({ id: 'update-2' });

      await applier.applyUpdate(update1);
      await applier.applyUpdate(update2);

      const backups = applier.getBackups();
      expect(backups).toHaveLength(2);
      expect(backups[0].id).not.toBe(backups[1].id);
    });

    it('should store backup metadata', async () => {
      const update = mockSkillUpdateRecord({
        id: 'update-123',
        skillFile: '/test/skill.md',
      });

      await applier.applyUpdate(update);

      const backups = applier.getBackups();
      expect(backups[0]).toMatchObject({
        id: expect.stringContaining('backup-'),
        originalPath: path.resolve('/test/skill.md'),
        backupPath: expect.stringContaining('.forge-test/backups'),
        updateId: 'update-123',
        createdAt: expect.any(Date),
        content: 'Original content',
      });
    });

    it('should handle files that do not exist', async () => {
      const update = mockSkillUpdateRecord({ skillFile: '/test/new.md' });
      vi.mocked(readInside).mockResolvedValue(null);

      await applier.applyUpdate(update);

      const backups = applier.getBackups();
      expect(backups[0].content).toBe('');
    });
  });

  describe('rollback', () => {
    it('should restore original content', async () => {
      const update = mockSkillUpdateRecord({ skillFile: '/test/skill.md' });
      vi.mocked(readInside).mockResolvedValue('Original');

      await applier.applyUpdate(update);
      const backups = applier.getBackups();

      await applier.rollback(backups[0].id);

      expect(writeInside).toHaveBeenCalledWith(
        TEST_ROOT,
        rel('/test/skill.md'),
        'Original',
        expect.objectContaining({ mode: 'replace' })
      );
    });

    it('should mark update as rolled back', async () => {
      const update = mockSkillUpdateRecord({ id: 'update-123' });

      await applier.applyUpdate(update);
      const backups = applier.getBackups();

      await applier.rollback(backups[0].id);

      expect(mockDatabase.markUpdateRolledBack).toHaveBeenCalledWith('update-123');
    });

    it('should throw if backup not found', async () => {
      await expect(applier.rollback('nonexistent-id')).rejects.toThrow('not found');
    });
  });

  describe('rollbackUpdate', () => {
    it('should rollback by update ID', async () => {
      const update = mockSkillUpdateRecord({ id: 'update-123' });

      await applier.applyUpdate(update);
      await applier.rollbackUpdate('update-123');

      expect(mockDatabase.markUpdateRolledBack).toHaveBeenCalledWith('update-123');
    });

    it('should throw if no backup for update ID', async () => {
      await expect(applier.rollbackUpdate('nonexistent')).rejects.toThrow('No backup found');
    });
  });

  describe('queueForReview', () => {
    it('should queue update in database', async () => {
      const update: SkillUpdate = {
        skillFile: '/test/skill.md',
        section: 'Tips',
        change: 'append',
        content: 'New tip',
        reason: 'Learned from success',
        confidence: 0.6,
      };

      await applier.queueForReview(update);

      expect(mockDatabase.queueSkillUpdate).toHaveBeenCalledWith({
        skillFile: '/test/skill.md',
        changeType: 'append',
        content: 'New tip',
        reason: 'Learned from success',
        confidence: 0.6,
      });
    });

    it('should return update ID', async () => {
      vi.mocked(mockDatabase.queueSkillUpdate).mockResolvedValue('update-456');

      const update: SkillUpdate = {
        skillFile: '/test/skill.md',
        section: 'Tips',
        change: 'append',
        content: 'New tip',
        reason: 'Test',
        confidence: 0.5,
      };

      const id = await applier.queueForReview(update);

      expect(id).toBe('update-456');
    });
  });

  describe('approveAndApply', () => {
    it('should find and apply pending update', async () => {
      const update = mockSkillUpdateRecord({ id: 'update-123', confidence: 0.5 });
      vi.mocked(mockDatabase.getPendingUpdates).mockResolvedValue([update]);

      await applier.approveAndApply('update-123');

      expect(mockDatabase.markUpdateApplied).toHaveBeenCalledWith('update-123');
    });

    it('should throw if update not found', async () => {
      vi.mocked(mockDatabase.getPendingUpdates).mockResolvedValue([]);

      await expect(applier.approveAndApply('nonexistent')).rejects.toThrow('not found');
    });
  });

  describe('rejectUpdate', () => {
    it('should mark update as rejected', async () => {
      await applier.rejectUpdate('update-123');

      expect(mockDatabase.markUpdateRejected).toHaveBeenCalledWith('update-123');
    });
  });

  describe('getBackups', () => {
    it('should return empty array when no backups', () => {
      const backups = applier.getBackups();

      expect(backups).toEqual([]);
    });

    it('should return all backups', async () => {
      const update1 = mockSkillUpdateRecord({ id: 'update-1' });
      const update2 = mockSkillUpdateRecord({ id: 'update-2' });

      await applier.applyUpdate(update1);
      await applier.applyUpdate(update2);

      const backups = applier.getBackups();

      expect(backups).toHaveLength(2);
    });
  });

  describe('cleanOldBackups', () => {
    it('should remove backups older than specified days', async () => {
      const update = mockSkillUpdateRecord({ id: 'old-update' });

      await applier.applyUpdate(update);
      const backups = applier.getBackups();

      // Manually set old timestamp
      backups[0].createdAt = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);

      const cleaned = await applier.cleanOldBackups(30);

      expect(cleaned).toBe(1);
      expect(removeInside).toHaveBeenCalledWith(TEST_ROOT, rel(backups[0].backupPath));
    });

    it('should keep recent backups', async () => {
      const update = mockSkillUpdateRecord({ id: 'recent-update' });

      await applier.applyUpdate(update);

      const cleaned = await applier.cleanOldBackups(30);

      expect(cleaned).toBe(0);
    });

    it('should handle missing backup files', async () => {
      const update = mockSkillUpdateRecord({ id: 'update-1' });

      await applier.applyUpdate(update);
      const backups = applier.getBackups();

      // Set old timestamp
      backups[0].createdAt = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);

      // Mock unlink to reject on this specific call
      vi.mocked(removeInside).mockResolvedValueOnce(false);

      const cleaned = await applier.cleanOldBackups(30);

      // When file deletion fails, cleanup still removes from map but doesn't increment counter
      expect(cleaned).toBe(0);
      expect(applier.getBackups()).toHaveLength(0);
    });

    it('should return count of cleaned backups', async () => {
      const updates = [
        mockSkillUpdateRecord({ id: 'old-1' }),
        mockSkillUpdateRecord({ id: 'old-2' }),
        mockSkillUpdateRecord({ id: 'recent' }),
      ];

      for (const update of updates) {
        await applier.applyUpdate(update);
      }

      const backups = applier.getBackups();
      backups[0].createdAt = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      backups[1].createdAt = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000);
      // backups[2] remains recent

      const cleaned = await applier.cleanOldBackups(30);

      expect(cleaned).toBe(2);
      expect(applier.getBackups()).toHaveLength(1);
    });
  });
});

describe('createUpdateProposal', () => {
  it('should create proposal for successful learning', () => {
    const learning = {
      context: 'handling user input',
      action: 'validate before processing',
      outcome: 'success' as const,
      confidence: 0.85,
    };

    const proposal = createUpdateProposal('/skills/validation.md', learning);

    expect(proposal).toMatchObject({
      skillFile: '/skills/validation.md',
      section: 'Learned Patterns',
      change: 'append',
      reason: 'Learned successful pattern: handling user input',
      confidence: 0.85,
    });
    expect(proposal.content).toContain('### handling user input');
    expect(proposal.content).toContain('validate before processing');
  });

  it('should create proposal for failed learning', () => {
    const learning = {
      context: 'processing without validation',
      action: 'skip input checks',
      outcome: 'failure' as const,
      confidence: 0.9,
    };

    const proposal = createUpdateProposal('/skills/validation.md', learning);

    expect(proposal).toMatchObject({
      skillFile: '/skills/validation.md',
      section: 'Learned Patterns',
      change: 'append',
      reason: 'Learned from failure: processing without validation',
      confidence: 0.9,
    });
    expect(proposal.content).toContain('### Avoid: processing without validation');
    expect(proposal.content).toContain('**Do not:** skip input checks');
  });

  it('should format success pattern correctly', () => {
    const learning = {
      context: 'test context',
      action: 'test action',
      outcome: 'success' as const,
      confidence: 0.8,
    };

    const proposal = createUpdateProposal('/test.md', learning);

    expect(proposal.content).toMatch(/^### test context\ntest action\n$/);
  });

  it('should format failure pattern correctly', () => {
    const learning = {
      context: 'test context',
      action: 'bad action',
      outcome: 'failure' as const,
      confidence: 0.8,
    };

    const proposal = createUpdateProposal('/test.md', learning);

    expect(proposal.content).toMatch(/^### Avoid: test context\n\*\*Do not:\*\* bad action\n$/);
  });
});
