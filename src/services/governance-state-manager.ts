/**
 * Governance State Manager
 * Handles state rotation, validation, and persistence
 */

import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { getLogger } from "../utils/logger";
import { ContainedPathError, ensureDirInside, readCapped, readCappedBytes, removeInside, replaceInside, writeInside } from "./contained-fs";
import { isSampleConstitution } from "../core/sample-texts";
import { hideFromGit } from "./hide-from-git";
import { canonicalStringify, mergeLists } from "./merge-lists";

const logger = getLogger("governance-state-manager");
import type {
  GovernanceState,
  GovernanceConfig,
  SentinelEntry,
} from "../types/governance.types.js";

// Governance files are written only inside the project, never through a
// symlinked or hardlinked file or folder (GHSA-c6cm-5wpm-gx44, contained-fs.ts).
const STATE_FILE = ".claude/governance.json";
const RUNTIME_FILE = ".forge/governance-runtime.json";
const BACKUP_DIR = ".claude/governance/backups";
// For reads and writes alike: a file that could not be written back is refused, not loaded and replaced.
const MAX_STATE_BYTES = 16 * 1024 * 1024;

/** A longer list of workstreams is not kept a second time in the runtime file. */
const MAX_SHARED_CHARS = 1024 * 1024;

/** The workstreams when both files were last in step: their fingerprint, and the list itself. */
interface SharedWorkstreams {
  synced: string | undefined;
  shared: unknown[] | undefined;
}

/**
 * Whether a file could not be read because of what is on disk (a device, a file over the limit) and
 * not because it is missing or broken. A file reached through a link is still read, as it always
 * was; only writes refuse links.
 */
function isRefused(error: unknown): boolean {
  return error instanceof ContainedPathError;
}

export class GovernanceStateManager {
  private projectRoot: string;
  /**
   * Versioned constitution — `.claude/governance.json`. Human-authored,
   * committed, and NOT rewritten by runtime activity.
   */
  private statePath: string;
  /**
   * Runtime state — `.forge/governance-runtime.json`. Grows on every server
   * start and hook fire (sentinelLog, timestamps, workstream progress), so it
   * lives on an untracked path. Keeping it inside the versioned file made the
   * git tree dirty on every run (DIRECTIVE-NXTG-20260718-04 item 3).
   */
  private runtimePath: string;
  private configPath: string;
  private backupDir: string;
  /** An object, so that it is one and the same in every pinned() copy. */
  private readonly reported = { brokenState: false };

  constructor(projectRoot: string) {
    this.projectRoot = projectRoot;
    this.statePath = path.join(projectRoot, ".claude/governance.json");
    this.runtimePath = path.join(projectRoot, ".forge/governance-runtime.json");
    this.configPath = path.join(projectRoot, ".claude/governance/config.json");
    this.backupDir = path.join(projectRoot, ".claude/governance/backups");
  }

  /**
   * Fields that mutate at runtime and must stay OUT of the git-tracked
   * `.claude/governance.json`. Everything NOT in this set stays versioned.
   *
   * This is an allowlist of what to STRIP, deliberately not an allowlist of
   * what to keep. The original split kept only `version` + `constitution` and
   * swept everything else to the runtime file — which silently dropped fields
   * forge-ui does not model but another product owns: governance-mcp reads
   * `project` (identity), `qualityGates`, and `metrics` from this file
   * (contracts: forge-plugin/docs/governance-mcp-governance-json-contract.md).
   * Inverting the rule means any field this project does not explicitly claim
   * as volatile — including a field a future product version adds — is
   * preserved by default rather than lost. NEXUS: DIRECTIVE-NXTG-20260719-18
   * Leg B / Codex re-gate 14.
   */
  private static readonly RUNTIME_ONLY_FIELDS = [
    "timestamp",
    "sentinelLog",
    "metadata",
    "workerPool",
  ] as const;

  /**
   * `workstreams` is deliberately in BOTH halves.
   *
   * It is shared: governance-mcp reads it from the tracked file, while
   * forge-ui's own sync hook (`.claude/hooks/lib.sh`) mutates it in the runtime
   * file — the arrangement ccc259d established to stop that hook truncating the
   * tracked constitution. Keeping it in the runtime file leaves the hook and
   * ccc259d untouched; also snapshotting it into the versioned file gives
   * governance-mcp the value it consumes. currentWorkstreams decides which copy
   * is the current one. The content comparison in writeState still gates
   * the tracked write, so idle running (sentinel + timestamp churn, both
   * runtime-only) does not dirty the tree — only a real workstream milestone
   * does, which is legitimate governance state.
   */
  private static readonly RUNTIME_MIRRORED_FIELDS = ["workstreams"] as const;

  private splitState(state: GovernanceState): {
    versioned: Record<string, unknown>;
    runtime: Record<string, unknown>;
  } {
    const runtimeOnly = new Set<string>(
      GovernanceStateManager.RUNTIME_ONLY_FIELDS,
    );
    const runtimeMirrored = new Set<string>(
      GovernanceStateManager.RUNTIME_MIRRORED_FIELDS,
    );

    // Volatile → runtime file only. Everything else (constitution, version,
    // and any foreign field another product owns) → tracked file.
    // Shared working-copy fields additionally live in the runtime file.
    // fromEntries, so that no key ("__proto__") sets an object's prototype instead.
    const entries = Object.entries(state);
    return {
      versioned: Object.fromEntries(entries.filter(([key]) => !runtimeOnly.has(key))),
      runtime: Object.fromEntries(entries.filter(([key]) => runtimeOnly.has(key) || runtimeMirrored.has(key))),
    };
  }

  /**
   * Both halves as one state. The runtime file decides its own fields; for any other field it only
   * fills in what the tracked file does not have, so it never undoes a change to that file.
   */
  private mergeHalves(versioned: Record<string, unknown>, runtime: Record<string, unknown>): Record<string, unknown> {
    const own = new Set<string>(GovernanceStateManager.RUNTIME_ONLY_FIELDS);
    const merged = { ...runtime, ...versioned, ...Object.fromEntries(Object.entries(runtime).filter(([key]) => own.has(key))) };
    if (Array.isArray(versioned.workstreams) && Array.isArray(runtime.workstreams)) {
      merged.workstreams = this.currentWorkstreams(versioned.workstreams, runtime.workstreams, this.sharedWorkstreams(runtime));
    }
    return merged;
  }

  /**
   * The workstreams from their two copies. `synced` is the fingerprint of the tracked copy when both
   * were last in step, so the copy that changed since then is the current one, also when it was
   * emptied. When both changed (the hook's progress here, a git pull there), they are put together
   * entry by entry, with the copy they shared.
   *
   * An empty runtime copy with no such fingerprint says nothing: forge-ui and the hook write an empty
   * list when they find none. It never replaces what governance.json holds.
   */
  private currentWorkstreams(tracked: unknown[], runtime: unknown[], { synced, shared }: SharedWorkstreams): unknown[] {
    if (synced === this.fingerprint(tracked)) return runtime;
    if (runtime.length === 0 || synced === this.fingerprint(runtime)) return tracked;
    return mergeLists(shared ?? [], tracked, runtime);
  }

  /** What a runtime file says about the last time both copies were in step, if anything. */
  private sharedWorkstreams(runtime: Record<string, unknown>): SharedWorkstreams {
    const { trackedWorkstreams, sharedWorkstreams } = (runtime.metadata ?? {}) as Record<string, unknown>;
    const synced = typeof trackedWorkstreams === "string" ? trackedWorkstreams : undefined;
    // An older version keeps the list as it is but writes a new fingerprint: then the list is too old.
    const fits = Array.isArray(sharedWorkstreams) && this.fingerprint(sharedWorkstreams) === synced;
    return { synced, shared: fits ? (sharedWorkstreams as unknown[]) : undefined };
  }

  private fingerprint(value: unknown): string {
    return crypto.createHash("sha256").update(canonicalStringify(value)).digest("hex").substring(0, 16);
  }

  /** Strict: a lenient read would put U+FFFD in place of other bytes, and the next write save that. */
  private decode(bytes: Buffer): string {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  }

  /**
   * A valid state with nothing in it. The directive, the vision and the confidence are the project's
   * to write: what is not recorded is left out, never made up.
   */
  createInitialState(): GovernanceState {
    const now = new Date().toISOString();
    return {
      version: 1,
      timestamp: now,
      constitution: {},
      workstreams: [],
      sentinelLog: [],
      metadata: {
        sessionId: `session-${Date.now()}`,
        projectPath: this.projectRoot,
        forgeVersion: "3.0.0",
        lastSync: now,
      },
    };
  }

  /** Switch to a different project root (for multi-project support) */
  setProjectRoot(newRoot: string): void {
    this.projectRoot = newRoot;
    this.reported.brokenState = false;
    this.statePath = path.join(newRoot, ".claude/governance.json");
    this.runtimePath = path.join(newRoot, ".forge/governance-runtime.json");
    this.configPath = path.join(newRoot, ".claude/governance/config.json");
    this.backupDir = path.join(newRoot, ".claude/governance/backups");
  }

  /** An object, so that it is one and the same in every copy that inTurn makes. */
  private readonly turns: { last: Promise<unknown> } = { last: Promise.resolve() };

  /**
   * Every write reads first and takes several steps. They run one after the other, or the second would
   * put back what the first one changed. And each stays in the project that was open when it was asked
   * for: another one can be opened between two steps. Never from inside a turn.
   */
  private inTurn<T>(work: (here: this) => Promise<T>): Promise<T> {
    const { projectRoot, statePath, runtimePath, configPath, backupDir } = this;
    const here: this = Object.assign(Object.create(this), { projectRoot, statePath, runtimePath, configPath, backupDir });
    const turn = this.turns.last.then(() => work(here));
    this.turns.last = turn.catch(() => undefined);
    return turn;
  }

  /**
   * Get the governance of a project that is opened ready, the way a start of the server does: what is
   * there is kept, and only what is missing is created. Without it, a new project shows an error.
   * `onLoaded` gets what was read, also when it cannot be written back.
   */
  prepare(onLoaded?: (loaded: { state: GovernanceState; found: "whole" | "part" | "none" }) => void): Promise<GovernanceState> {
    return this.inTurn(async (here) => {
      const loaded = await here.loadOrCreateState();
      onLoaded?.(loaded);
      await here.writeBothHalves(loaded.state);
      return loaded.state;
    });
  }

  /** The workstreams of each state that was read from the files, as they were then. */
  private readonly readLists = new WeakMap<GovernanceState, unknown[]>();

  private asRead(state: GovernanceState): GovernanceState {
    this.readLists.set(state, structuredClone(state.workstreams));
    return state;
  }

  /**
   * The workstreams to save. A pull or the hook may have changed the files since `state` was read: then
   * only what the caller changed in it is applied to what they hold now. When they hold what they held
   * then, or the state was not read from them, it is saved as it is. Read the state again before a
   * second save: `before` stays the list of the read.
   */
  private workstreamsToSave(state: GovernanceState, onDisk: Record<string, unknown>, runtimeOnDisk: Record<string, unknown>): unknown[] {
    const before = this.readLists.get(state);
    const now = this.mergeHalves(onDisk, runtimeOnDisk).workstreams;
    if (!before || !Array.isArray(now) || canonicalStringify(before) === canonicalStringify(now)) return state.workstreams;
    return mergeLists(before, now, state.workstreams);
  }

  /**
   * Read governance state with validation
   */
  async readState(): Promise<GovernanceState> {
    try {
      const bytes = await readCappedBytes(this.statePath, { maxBytes: MAX_STATE_BYTES });

      // Treat empty file same as missing
      if (!bytes.toString("utf-8").trim()) {
        throw new Error("Governance state not found");
      }

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(this.decode(bytes)) as Record<string, unknown>;
      } catch (error) {
        throw new Error(`${STATE_FILE} is not valid JSON, so it is left as it is until it is repaired: ${error instanceof Error ? error.message : error}`);
      }

      // Overlay runtime state from the untracked file. When it is absent we
      // fall back to whatever the versioned file still carries, which
      // transparently migrates projects written under the old single-file
      // layout — their first write moves those fields across.
      const runtime = await this.readRuntimeState();
      let state = this.mergeHalves(parsed, runtime) as unknown as GovernanceState;

      // A file that already satisfies forge-ui's schema is returned as-is.
      if (this.isValidState(state)) {
        return this.asRead(state);
      }

      // Otherwise it may be ANOTHER product's governance.json — governance-mcp
      // writes `{ version:"3.0.0", project:{name}, workstreams, qualityGates }`
      // with no `constitution`/`metadata`/`timestamp` and a STRING version.
      // The old behaviour let this fall through to the startup's reseed, which
      // overwrote the file with a fresh forge-ui state — dropping `project`
      // (identity), `qualityGates`, and emptying `workstreams`. That is the
      // GOVERNANCE_SCHEMA_DIVERGENCE the L3 harness caught (DIRECTIVE-...-18
      // Leg B, re-gate 14 Item 1). Instead, FILL forge-ui's own missing fields
      // from defaults and PRESERVE every field already present — the foreign
      // product's data wins on every key it set.
      if (this.looksLikeGovernance(parsed)) {
        state = this.normalizeForeignState(this.mergeHalves(parsed, runtime));
        if (this.isValidState(state)) {
          return this.asRead(state);
        }
      }

      throw new Error("Invalid state structure");
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === "ENOENT" ||
        (error instanceof Error && error.message === "Governance state not found")
      ) {
        // A project with nothing of its own to say has only forge-ui's own half.
        const runtime = await this.readRuntimeState();
        if (Object.keys(runtime).length > 0) {
          const state = this.normalizeForeignState(this.mergeHalves({}, runtime));
          if (this.isValidState(state)) return this.asRead(state);
        }
        throw new Error("Governance state not found");
      }
      throw error;
    }
  }

  /**
   * The state to start from: everything both files hold, and defaults only for what is missing.
   * - `whole`: both halves were there (or one file from before the split that holds everything).
   * - `part`: something was missing or unreadable and is a default in `state`.
   * - `none`: neither file exists.
   *
   * Throws when a file cannot be looked at (over the limit, no permission): nothing may be written
   * then. A fresh clone has only governance.json, because .forge/ is not committed (#153).
   */
  async loadOrCreateState(): Promise<{ state: GovernanceState; found: "whole" | "part" | "none" }> {
    const versioned = await this.readHalf(this.statePath);
    const runtime = await this.readHalf(this.runtimePath);
    const kept: unknown = this.mergeHalves(versioned.data, runtime.data);
    if (versioned.status === "ok" && runtime.status !== "broken" && this.isValidState(kept)) {
      return { state: this.asRead(kept), found: "whole" };
    }
    return {
      state: this.asRead(this.normalizeForeignState(kept as Record<string, unknown>)),
      found: versioned.status === "missing" && runtime.status === "missing" ? "none" : "part",
    };
  }

  /**
   * One of the two files, as far as it can be read. `broken` means it holds something that is not
   * in `data`: it is not a JSON object, or a field forge-ui uses (or a log entry) has the wrong type. Such a file
   * must not be replaced without keeping it. A link to a device or a pipe reads as missing for the
   * runtime file; the write refuses it.
   */
  private async readHalf(filePath: string): Promise<{
    status: "ok" | "missing" | "broken";
    data: Record<string, unknown>;
  }> {
    let bytes: Buffer;
    try {
      bytes = await readCappedBytes(filePath, { maxBytes: MAX_STATE_BYTES });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing", data: {} };
      if (filePath === this.runtimePath && error instanceof ContainedPathError && error.reason !== "too-large") {
        return { status: "missing", data: {} };
      }
      throw error;
    }
    let parsed: unknown;
    try {
      const text = this.decode(bytes);
      if (!text.trim()) return { status: "missing", data: {} };
      parsed = JSON.parse(text);
    } catch {
      return { status: "broken", data: {} };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { status: "broken", data: {} };

    const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
    const usable = new Map<string, (v: unknown) => boolean>([
      ["version", (v) => typeof v === "number" || typeof v === "string"],
      ["timestamp", (v) => typeof v === "string"],
      ["constitution", isObject],
      ["metadata", isObject],
      ["workstreams", Array.isArray],
      ["sentinelLog", Array.isArray],
    ]);
    let whole = true;
    const data: [string, unknown][] = [];
    for (const [key, value] of Object.entries(parsed)) {
      const check = usable.get(key);
      // null says as much as a missing field: the default takes its place.
      if (check && value === null) continue;
      if (check && !check(value)) {
        whole = false;
      } else if (key === "sentinelLog") {
        const good = (value as unknown[]).filter(isObject);
        if (good.length < (value as unknown[]).length) whole = false;
        data.push([key, good]);
      } else {
        data.push([key, value]);
      }
    }
    return { status: whole ? "ok" : "broken", data: Object.fromEntries(data) };
  }

  /**
   * Read the untracked runtime half. Returns an empty object when it does not
   * exist yet (fresh project, or one still on the legacy single-file layout)
   * so the caller can fall back to the versioned file's fields.
   */
  private async readRuntimeState(): Promise<Record<string, unknown>> {
    try {
      return (await this.readHalf(this.runtimePath)).data;
    } catch (error) {
      // Over the limit is not the same as missing: the next write would replace the log it holds.
      if (error instanceof ContainedPathError && error.reason === "too-large") throw error;
      // Missing or unparseable runtime state is not fatal — governance still
      // reads from the versioned constitution.
      return {};
    }
  }

  /**
   * Guarantee the runtime file exists on disk, migrating a legacy single-file
   * state into it if needed. Returns true if it had to create the file.
   *
   * Callers that watch the runtime path MUST await this first. On the legacy
   * upgrade path `readState()` succeeds from the versioned file alone, so
   * nothing else forces the runtime file into existence, and a watcher
   * registered against the missing path throws ENOENT at startup.
   */
  ensureRuntimeState(): Promise<boolean> {
    return this.inTurn(async (here) => {
      try {
        await fs.access(here.runtimePath);
        return false; // already present
      } catch {
        // Absent: materialize it from current state (which merges any legacy
        // runtime fields still living in the versioned file).
        const state = await here.readState();
        await here.writeBothHalves(state);
        return true;
      }
    });
  }

  /**
   * Write governance state with rotation and backup
   */
  writeState(state: GovernanceState): Promise<void> {
    return this.inTurn((here) => here.writeBothHalves(state));
  }

  private async writeBothHalves(state: GovernanceState): Promise<void> {
    // Load config to get rotation settings
    const config = await this.readConfig();

    // Rotate sentinel logs if needed
    const rotatedState = this.rotateSentinelLogs(state, config);

    // Update timestamp
    rotatedState.timestamp = new Date().toISOString();
    rotatedState.metadata.lastSync = rotatedState.timestamp;

    // Both files are looked at before either is written, so one that cannot be read (over the limit,
    // no permission, a device) stops the write, whatever state it was called with.
    const onDisk = await this.readHalf(this.statePath);
    const runtimeOnDisk = await this.readHalf(this.runtimePath);

    rotatedState.workstreams = this.workstreamsToSave(state, onDisk.data, runtimeOnDisk.data) as GovernanceState["workstreams"];

    // The tracked half goes first: the runtime half records what the tracked file then holds. When
    // the tracked one cannot be written, the log is still saved, and the error is passed on after.
    let trackedError: unknown;
    try {
      await this.writeTracked(rotatedState, onDisk);
    } catch (error) {
      trackedError = error;
    }
    const inStep =
      trackedError === undefined &&
      (onDisk.status !== "broken" || this.fingerprint(onDisk.data.workstreams ?? null) === this.fingerprint(rotatedState.workstreams));
    const { synced, shared } = inStep
      ? { synced: this.fingerprint(rotatedState.workstreams), shared: rotatedState.workstreams }
      : this.sharedWorkstreams(runtimeOnDisk.data);
    // A key with no value would count in the checksum, but not be there when the file is read back.
    delete rotatedState.metadata.trackedWorkstreams;
    delete rotatedState.metadata.sharedWorkstreams;
    if (synced !== undefined) rotatedState.metadata.trackedWorkstreams = synced;
    // Without the list a later merge keeps every entry, but cannot tell who removed or changed what:
    // then the values here stay.
    if (shared && JSON.stringify(shared).length <= MAX_SHARED_CHARS) rotatedState.metadata.sharedWorkstreams = shared;

    // Add checksum for integrity (must be after all mutations)
    rotatedState.metadata.checksum = this.calculateChecksum(rotatedState);

    // Fields that go to governance.json have nowhere to go while it is left alone: those that came
    // from the runtime file stay there.
    const kept = onDisk.status === "broken" ? runtimeOnDisk.data : {};

    // Runtime half → untracked path. Atomic write via temp file. One that cannot be read whole is
    // kept under another name, as it is.
    await hideFromGit(this.projectRoot, ".forge", [".gitignore", "governance-runtime.json*", "checkpoints/"]);
    const keptAs = await replaceInside(this.projectRoot, RUNTIME_FILE, JSON.stringify({ ...kept, ...this.splitState(rotatedState).runtime }, null, 2), {
      maxBytes: MAX_STATE_BYTES,
      keepOld: runtimeOnDisk.status === "broken",
    });
    if (keptAs) logger.warn(`${RUNTIME_FILE} could not be read whole. It is kept as ${keptAs}, and a new one is written.`);
    if (trackedError !== undefined) throw trackedError;

    // Create backup if enabled. Not of a state that stands in for an unreadable file: enough of
    // those would push the last good backup out.
    if (config.stateManagement.backupEnabled && onDisk.status !== "broken" && (onDisk.status === "ok" || this.hasContent(this.splitState(rotatedState).versioned))) {
      await this.createBackup(rotatedState);
    }
  }

  /**
   * Versioned half → written ONLY when it actually changed. Runtime activity must never dirty the
   * git tree, so an unchanged constitution is left byte-identical rather than rewritten with a new
   * timestamp. The comparison is by CONTENT, not bytes: a trailing newline from `jq` or another key
   * order is not a change, and neither is a field the file does not have and forge-ui only assumes.
   *
   * A file that cannot be read whole is the project's own (a merge conflict, say): it is never
   * written over, and the person who can repair it is told.
   */
  private async writeTracked(
    state: GovernanceState,
    onDisk: { status: "ok" | "missing" | "broken"; data: Record<string, unknown> },
  ): Promise<void> {
    if (onDisk.status === "broken") {
      if (!this.reported.brokenState) {
        this.reported.brokenState = true;
        logger.warn(`${STATE_FILE} could not be read whole, so it is left as it is. Repair or remove it; until then changes to it are not saved.`);
      }
      return;
    }
    const { versioned } = this.splitState(state);
    if (onDisk.status === "missing" && !this.hasContent(versioned)) return;
    if (onDisk.status === "ok") {
      if (!Object.hasOwn(onDisk.data, "workstreams") && state.workstreams.length === 0) delete versioned.workstreams;
      if (!Object.hasOwn(onDisk.data, "version") && state.version === 1) delete versioned.version;
      // An older version kept the log and its own dates in this file too. They are not forge-ui's to
      // take out of the project's file: it is not changed for them, and they stay when it is.
      const own = new Set<string>(GovernanceStateManager.RUNTIME_ONLY_FIELDS);
      const old = Object.fromEntries(Object.entries(onDisk.data).filter(([key]) => own.has(key)));
      Object.assign(versioned, old);
      if (canonicalStringify(onDisk.data) === canonicalStringify(versioned)) return;
    }
    // In the order the file has, so that git shows only what changed.
    const has = Object.keys(onDisk.data).filter((key) => Object.hasOwn(versioned, key));
    const ordered = Object.fromEntries([...new Set([...has, ...Object.keys(versioned)])].map((key) => [key, versioned[key]]));
    // Trailing newline keeps the file POSIX-clean and stable against tools
    // (jq, editors) that add one.
    await replaceInside(this.projectRoot, STATE_FILE, JSON.stringify(ordered, null, 2) + "\n", {
      maxBytes: MAX_STATE_BYTES,
    });
  }

  /** Whether there is anything in a versioned half that is worth a file in the project. */
  private hasContent({ version: _version, constitution, workstreams, ...others }: Record<string, unknown>): boolean {
    const empty = (value: unknown) => value === undefined || value === null || Object.keys(value).length === 0;
    return !empty(constitution) || !empty(workstreams) || Object.keys(others).length > 0;
  }

  /**
   * Write the project's directive. Our old sample text is replaced as a whole. A constitution that
   * somebody wrote is not changed from here: false.
   */
  setDirective(directive: string): Promise<boolean> {
    return this.inTurn(async (here) => {
      if ((await here.readHalf(here.statePath)).status === "broken") {
        throw new Error(`${STATE_FILE} could not be read whole, so it is left as it is until it is repaired`);
      }
      const { state } = await here.loadOrCreateState();
      if (state.constitution.directive && !isSampleConstitution(state.constitution)) return false;
      const own = isSampleConstitution(state.constitution) ? {} : state.constitution;
      state.constitution = { ...own, directive, updatedBy: "dashboard", updatedAt: new Date().toISOString() };
      await here.writeBothHalves(state);
      return true;
    });
  }

  /**
   * Rotate sentinel logs to prevent unbounded growth
   */
  private rotateSentinelLogs(
    state: GovernanceState,
    config: GovernanceConfig,
  ): GovernanceState {
    const maxEntries = config.sentinelLog.maxEntries;
    const retentionDays = config.sentinelLog.retentionDays;
    const persistCritical = config.sentinelLog.persistCritical;

    let logs = [...state.sentinelLog];

    // Filter by retention period
    const cutoffTime = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    logs = logs.filter((log) => {
      const isRecent = log.timestamp > cutoffTime;
      const isCritical =
        persistCritical && (log.type === "CRITICAL" || log.type === "ERROR");
      return isRecent || isCritical;
    });

    // Limit to max entries (keep most recent)
    if (logs.length > maxEntries) {
      // Always keep critical entries
      const critical = logs.filter(
        (log) => log.type === "CRITICAL" || log.type === "ERROR",
      );
      const nonCritical = logs.filter(
        (log) => log.type !== "CRITICAL" && log.type !== "ERROR",
      );

      // Take most recent non-critical entries
      const recentNonCritical = nonCritical.slice(
        -(maxEntries - critical.length),
      );

      logs = [...critical, ...recentNonCritical].sort(
        (a, b) => a.timestamp - b.timestamp,
      );
    }

    return {
      ...state,
      sentinelLog: logs,
    };
  }

  /**
   * Create timestamped backup of current state
   */
  private async createBackup(state: GovernanceState): Promise<void> {
    try {
      // Create backup filename with timestamp
      const timestamp = new Date()
        .toISOString()
        .replace(/:/g, "-")
        .split(".")[0];
      await hideFromGit(this.projectRoot, BACKUP_DIR);
      // Write backup (creates the backup folder inside the project if needed)
      await writeInside(this.projectRoot, `${BACKUP_DIR}/state-${timestamp}.json`, JSON.stringify(state, null, 2), {
        maxBytes: MAX_STATE_BYTES,
      });

      // Rotate old backups
      await this.rotateBackups();
    } catch (error) {
      // Non-critical error, log but don't throw
      logger.error(`Failed to create backup: ${error}`);
    }
  }

  /**
   * Remove old backups beyond retention limit
   */
  private async rotateBackups(): Promise<void> {
    try {
      const config = await this.readConfig();
      const maxBackups = config.stateManagement.maxBackups;

      // Only a real backup folder inside the project; a symlinked one is refused.
      const backupDir = await ensureDirInside(this.projectRoot, BACKUP_DIR, { create: false });
      if (backupDir === null) return;
      const files = await fs.readdir(backupDir);
      const backupFiles = files
        .filter((f) => f.startsWith("state-") && f.endsWith(".json"))
        .sort()
        .reverse(); // Most recent first

      // Delete old backups beyond max
      if (backupFiles.length > maxBackups) {
        const toDelete = backupFiles.slice(maxBackups);
        await Promise.all(
          toDelete.map((file) => removeInside(this.projectRoot, `${BACKUP_DIR}/${file}`)),
        );
      }
    } catch (error) {
      logger.error(`Failed to rotate backups: ${error}`);
    }
  }

  /**
   * Calculate checksum for state integrity validation
   */
  private calculateChecksum(state: GovernanceState): string {
    // Remove checksum field before calculating
    const { metadata, ...stateWithoutChecksum } = state;
    const { checksum, ...metadataWithoutChecksum } = metadata;

    const stateForHash = {
      ...stateWithoutChecksum,
      metadata: metadataWithoutChecksum,
    };

    return crypto
      .createHash("sha256")
      .update(canonicalStringify(stateForHash))
      .digest("hex")
      .substring(0, 16); // Use first 16 chars for brevity
  }

  /**
   * Validate state structure
   */
  private isValidState(state: unknown): state is GovernanceState {
    const v = (state as GovernanceState)?.version;
    return (
      typeof state === "object" &&
      state !== null &&
      // Shared field: governance-mcp writes a string ("3.0.0"), forge-ui seeds a
      // number. Accept either and never coerce it — the precedence rule is that
      // neither product rewrites the other's version. No code does arithmetic
      // on it (it is a schema tag), so widening the guard is safe.
      (typeof v === "number" || typeof v === "string") &&
      typeof (state as GovernanceState).timestamp === "string" &&
      typeof (state as GovernanceState).constitution === "object" &&
      Array.isArray((state as GovernanceState).workstreams) &&
      Array.isArray((state as GovernanceState).sentinelLog) &&
      typeof (state as GovernanceState).metadata === "object"
    );
  }

  /**
   * True when a parsed file is a governance state, whole or in part, so what
   * is missing can be filled in.
   *
   * A `constitution` is the project's own, and all a fresh clone has (#153). A
   * bare `{version: 1}` is not enough to read as a state. `project`,
   * `qualityGates`, and `metrics` are governance-mcp-owned; a NON-EMPTY
   * `workstreams` is shared state with real content to keep. NEXUS:
   * DIRECTIVE-NXTG-20260719-18 Leg B.
   */
  private looksLikeGovernance(parsed: Record<string, unknown>): boolean {
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return false;
    }
    const hasOwnField = ["constitution", "project", "qualityGates", "metrics"].some(
      (k) => parsed[k] != null,
    );
    const hasContentWorkstreams =
      Array.isArray(parsed.workstreams) && parsed.workstreams.length > 0;
    return hasOwnField || hasContentWorkstreams;
  }

  /**
   * Fill forge-ui's own required fields from defaults, WITHOUT overwriting any
   * field the parsed file already set.
   *
   * Merge direction is the whole point: defaults first, parsed last, so every
   * value another product wrote — `project` (kept whole, so `name`/`vision`/
   * `goals` and any future sub-field ride along), `qualityGates`, a NON-EMPTY
   * `workstreams`, a string `version` — wins over the default. forge-ui only
   * supplies what is missing (`constitution`, `timestamp`, `metadata`,
   * `sentinelLog`). NEXUS: DIRECTIVE-NXTG-20260719-18 Leg B.
   */
  private normalizeForeignState(
    parsed: Record<string, unknown>,
  ): GovernanceState {
    return { ...this.createInitialState(), ...parsed } as GovernanceState;
  }

  /**
   * Read governance config
   */
  private async readConfig(): Promise<GovernanceConfig> {
    try {
      const data = await readCapped(this.configPath, { maxBytes: MAX_STATE_BYTES });
      return JSON.parse(data);
    } catch (error) {
      // Refused, not missing: its retention settings are unknown, and the default ones could drop entries.
      if (isRefused(error)) throw error;
      // Return default config if file doesn't exist
      const { DEFAULT_GOVERNANCE_CONFIG } =
        await import("../types/governance.types.js");
      return DEFAULT_GOVERNANCE_CONFIG;
    }
  }

  /**
   * Append sentinel log entry with automatic rotation
   */
  appendSentinelLog(
    entry: Omit<SentinelEntry, "id" | "timestamp">,
  ): Promise<void> {
    return this.inTurn(async (here) => {
      const { state } = await here.loadOrCreateState();

      const newEntry: SentinelEntry = {
        id: `sentinel-${Date.now()}-${Math.random().toString(36).substring(7)}`,
        timestamp: Date.now(),
        ...entry,
      };

      state.sentinelLog.push(newEntry);

      await here.writeBothHalves(state);
    });
  }

  /**
   * Get most recent backup if available
   */
  async getLatestBackup(): Promise<GovernanceState | null> {
    try {
      const files = await fs.readdir(this.backupDir);
      const backupFiles = files
        .filter((f) => f.startsWith("state-") && f.endsWith(".json"))
        .sort()
        .reverse();

      if (backupFiles.length === 0) {
        return null;
      }

      const latestBackup = path.join(this.backupDir, backupFiles[0]);
      return JSON.parse(await readCapped(latestBackup));
    } catch (error) {
      return null;
    }
  }

  /**
   * Validate state integrity using checksum
   */
  async validateStateIntegrity(): Promise<{
    valid: boolean;
    message?: string;
  }> {
    try {
      const state = await this.readState();

      if (!state.metadata.checksum) {
        return { valid: true, message: "No checksum available (legacy state)" };
      }

      const calculatedChecksum = this.calculateChecksum(state);

      if (calculatedChecksum === state.metadata.checksum) {
        return { valid: true };
      } else {
        return {
          valid: false,
          message: `Checksum mismatch: expected ${state.metadata.checksum}, got ${calculatedChecksum}`,
        };
      }
    } catch (error) {
      return {
        valid: false,
        message: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }
}
