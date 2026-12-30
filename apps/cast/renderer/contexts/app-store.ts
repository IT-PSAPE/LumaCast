import { create } from 'zustand';
import type { Id } from '@lumacast/kernel';
import { useShallow } from 'zustand/react/shallow';
import { createDefaultNdiOutputConfigs, ndiOutputRecord } from '@lumacast/protocol';
import {
  applyPatch,
  invertPatch,
  isPassingRefusal,
  isSessionClient,
  isSessionHost,
  SNAPSHOT_TABLE_KEYS,
  type SessionProjectChange,
  type SessionState,
  type SnapshotPatch,
} from '@lumacast/protocol';
import type { AppSnapshot, NdiDiagnostics, NdiOutputConfig, NdiOutputConfigMap, NdiOutputName, NdiOutputState, PersistenceProgress } from '@lumacast/protocol';
import type { ThemeMode } from '../types/ui';
import { castApi, readProject, reportCastError } from '@renderer/runtime/cast-gateway';
import { markErrorShown, readableError } from '@renderer/runtime/readable-error';
import { rebaseMediaRows } from './media-library-adoption';
import {
  editedRowKeys, isEmptyPatch, mergePatches, onlyChangedRows, patchRowKeys, withoutConflicts, type RowKey,
} from './project-history';
import { notifySession } from './session/session-store';

// ─── Types ──────────────────────────────────────────────────────────

export type HistoryEntry =
  | { kind: 'snapshot'; snapshot: AppSnapshot; label: string }
  | {
    kind: 'patch';
    undoPatch: SnapshotPatch;
    redoPatch: SnapshotPatch;
    label: string;
    /** In a session: the change in which this entry first wrote each row. */
    writtenAt?: Map<RowKey, number>;
  };

export interface HistoryOptions {
  batchId?: string;
  label?: string;
  /** The caller puts the reason next to what failed, so the store does not say it too. */
  callerShowsFailure?: boolean;
  /** Names what failed in the notification, in place of saving changes. */
  action?: string;
  /** The project the edit was begun on, when that was before it was queued. */
  project?: number;
}

type SnapshotChange =
  | { kind: 'snapshot' | 'recovery'; snapshot: AppSnapshot }
  | { kind: 'patch'; patch: SnapshotPatch };

type LocalPatchSource = 'derivative' | 'library';

const UNDO_STACK_LIMIT = 50;
export { createHistoryBatchId } from './history-batch';

const HISTORY_NOUN: Partial<Record<keyof AppSnapshot, string>> = {
  presentations: 'presentation', lyrics: 'lyric', slides: 'slide', slideElements: 'object',
  mediaAssets: 'media asset', overlays: 'overlay', presentationThemes: 'theme',
  lyricThemes: 'theme', overlayThemes: 'theme', stages: 'stage', playlists: 'playlist',
  playlistEntries: 'playlist row', cues: 'cue', automations: 'automation',
  triggerBindings: 'trigger binding', playbackSchedules: 'schedule', slideTags: 'tag', timers: 'timer',
};

/**
 * `applyPatch` keeps the reference of every row a patch leaves alone, so only
 * the rows it wrote are ever serialized. Comparing whole tables that way costs
 * as much as the project is large, on every edit.
 */
function sameRow(before: unknown, after: unknown): boolean {
  return before === after || JSON.stringify(before) === JSON.stringify(after);
}

function sameRows(before: readonly unknown[], after: readonly unknown[]): boolean {
  return before === after || (before.length === after.length && before.every((row, index) => sameRow(row, after[index])));
}

function changedTables(previous: AppSnapshot, next: AppSnapshot, change: SnapshotChange) {
  const candidates = change.kind === 'patch'
    ? SNAPSHOT_TABLE_KEYS.filter((key) => (change.patch.upserts[key]?.length ?? 0) > 0
      || (change.patch.deletes[key]?.length ?? 0) > 0)
    : SNAPSHOT_TABLE_KEYS;
  return candidates.filter((key) => !sameRows(previous[key] ?? [], next[key] ?? []));
}

function describeChange(previous: AppSnapshot, next: AppSnapshot, changed: readonly (keyof AppSnapshot)[]): string {
  if (changed.length !== 1) return 'edit project';
  const key = changed[0];
  const before = (previous[key] ?? []) as { id: string; name?: string; title?: string; label?: string }[];
  const after = (next[key] ?? []) as typeof before;
  const noun = HISTORY_NOUN[key] ?? 'item';
  const beforeById = new Map(before.map((row) => [row.id, row]));
  const afterIds = new Set(after.map((row) => row.id));
  if (after.some((row) => !beforeById.has(row.id))) return `add ${noun}`;
  if (before.some((row) => !afterIds.has(row.id))) return `delete ${noun}`;
  const changedRows = after.filter((row) => !sameRow(beforeById.get(row.id), row));
  if (changedRows.length === 1) {
    const row = changedRows[0];
    const old = beforeById.get(row.id);
    if (old && (row.name !== old.name || row.title !== old.title || row.label !== old.label)) return `rename ${noun}`;
  }
  return `edit ${noun}`;
}

export interface AppStoreState {
  // Snapshot
  snapshot: AppSnapshot | null;
  /** Which project is open. Joining, leaving or moving to another host's changes it; a takeover or a re-read does not. */
  project: number;
  isLoadingSnapshot: boolean;
  snapshotLoadError: string | null;
  isRunningOperation: boolean;
  operationText: string | null;
  statusText: string;
  /** Bumped on every explicit status message so an identical repeat (Clear, Clear) is announced again. */
  statusSeq: number;
  statusTextSource: 'default' | 'media-derivatives' | 'persistence';
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string;
  redoLabel: string;
  // Theme
  themeMode: ThemeMode;
  systemPref: 'light' | 'dark';
  resolvedTheme: 'light' | 'dark';
  // NDI
  ndiDiagnostics: NdiDiagnostics | null;
  ndiOutputConfigs: NdiOutputConfigMap;
  ndiOutputState: NdiOutputState;

  // Actions
  mutate: (action: () => Promise<AppSnapshot>, begunOn?: number) => Promise<AppSnapshot>;
  mutatePatch: (action: () => Promise<SnapshotPatch>, history?: HistoryOptions) => Promise<AppSnapshot>;
  mutateWithResult: <T>(
    action: (current: AppSnapshot) => Promise<{ result: T; change?: SnapshotChange }>,
    batchId: string | null,
    /** Null for work that saves nothing, so any project will do. */
    begunOn?: number | null,
  ) => Promise<T>;
  applyPatchLocally: (patch: SnapshotPatch, source?: LocalPatchSource, previousSrc?: string) => Promise<AppSnapshot | null>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  /** Both are fed straight from main's events, never through the write queue: a write waits for them. */
  handleSessionState: (state: SessionState) => void;
  handleSessionProject: (change: SessionProjectChange) => void;
  setHistoryGuard: (guard: ((current: AppSnapshot, target: AppSnapshot) => boolean) | null) => void;
  runOperation: <T>(text: string, action: () => Promise<T>) => Promise<T>;
  setStatusText: (text: string) => void;
  setMediaDerivativeStatusText: (text: string | null) => void;
  handlePersistenceProgress: (progress: PersistenceProgress) => void;
  retrySnapshotLoad: () => Promise<void>;
  setThemeMode: (mode: ThemeMode) => void;
  setSystemPref: (pref: 'light' | 'dark') => void;
  setNdiDiagnostics: (diagnostics: NdiDiagnostics | null) => void;
  setNdiOutputConfigsState: (configs: NdiOutputConfigMap) => void;
  setNdiOutputStateValue: (state: NdiOutputState) => void;
  /** The last switch of an NDI output, when it did not take effect. */
  ndiSwitchFailure: { name: NdiOutputName; enabled: boolean; error: string | null } | null;
  setNdiOutputEnabled: (name: NdiOutputName, enabled: boolean) => Promise<void>;
  updateNdiOutputConfig: (name: NdiOutputName, config: Partial<NdiOutputConfig>) => void;
}

// ─── Local persistence helpers (theme) ─────────────────────────────

const THEME_STORAGE_KEY = 'cast-theme-mode';
const VALID_THEME_MODES = new Set<ThemeMode>(['light', 'dark', 'system']);

function readStoredThemeMode(): ThemeMode {
  if (typeof window === 'undefined') return 'dark';
  const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
  if (raw && VALID_THEME_MODES.has(raw as ThemeMode)) return raw as ThemeMode;
  return 'dark';
}

function readSystemPref(): 'light' | 'dark' {
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function resolveTheme(mode: ThemeMode, pref: 'light' | 'dark'): 'light' | 'dark' {
  return mode === 'system' ? pref : mode;
}

// ─── Module-level mutation queue & history (replaces useRef) ───────

let mutateQueue: Promise<void> = Promise.resolve();
let snapshotMirror: AppSnapshot | null = null;
const undoStack: HistoryEntry[] = [];
let redoStack: HistoryEntry[] = [];
let operationDepth = 0;
let snapshotInactivityWatchdog: { reset: () => void; dispose: () => void } | null = null;
let deferredLocalPatches: { patch: SnapshotPatch; source: LocalPatchSource; previousSrc?: string }[] = [];
let historyGuard: ((current: AppSnapshot, target: AppSnapshot) => boolean) | null = null;
const SNAPSHOT_INACTIVITY_TIMEOUT_MS = 15_000;

function createSnapshotInactivityWatchdog(onTimeout: () => void) {
  let timeoutId: number | null = null;
  const reset = () => {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
    timeoutId = window.setTimeout(onTimeout, SNAPSHOT_INACTIVITY_TIMEOUT_MS);
  };
  const dispose = () => {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
    timeoutId = null;
  };
  reset();
  return { reset, dispose };
}

function pushUndoEntry(entry: HistoryEntry) {
  undoStack.push(entry);
  if (undoStack.length > UNDO_STACK_LIMIT) undoStack.shift();
  redoStack = [];
}

function stepPatch(entry: Extract<HistoryEntry, { kind: 'patch' }>, direction: 'undo' | 'redo', current: AppSnapshot): SnapshotPatch {
  return withoutConflicts(current, direction === 'undo' ? entry.undoPatch : entry.redoPatch, rowsChangedByOthers(entry.writtenAt));
}

function historyTarget(entry: HistoryEntry, direction: 'undo' | 'redo', current: AppSnapshot): AppSnapshot {
  return entry.kind === 'snapshot' ? entry.snapshot : applyPatch(current, stepPatch(entry, direction, current));
}

function canStep(entry: HistoryEntry | undefined, direction: 'undo' | 'redo'): boolean {
  if (!entry || !snapshotMirror) return false;
  return !historyGuard || historyGuard(snapshotMirror, historyTarget(entry, direction, snapshotMirror));
}

function historyState() {
  return {
    canUndo: canStep(undoStack.at(-1), 'undo'),
    canRedo: canStep(redoStack.at(-1), 'redo'),
    undoLabel: undoStack.length ? `Undo ${undoStack.at(-1)!.label}` : 'Undo',
    redoLabel: redoStack.length ? `Redo ${redoStack.at(-1)!.label}` : 'Redo',
  };
}

// Only adjacent writes carrying the same batch id share an undo step.
// Publishing the first entry immediately keeps undo available while the
// agent waits for permission, and any intervening user edit starts a new run.
let lastBatchId: string | null = null;
/** A step that comes back to another history than it left must not join it. */
let historyClears = 0;

function recordEdit(
  prev: AppSnapshot,
  next: AppSnapshot,
  change: SnapshotChange,
  batchId: string | null,
  explicitLabel?: string,
  seq?: number,
): void {
  const changed = changedTables(prev, next, change);
  if (changed.length === 0) return;
  const top = batchId !== null && batchId === lastBatchId ? undoStack.at(-1) : undefined;
  lastBatchId = batchId;
  if (top) {
    // A whole-project entry already restores everything from before the batch.
    if (top.kind === 'snapshot') return;
    if (change.kind !== 'patch') {
      undoStack[undoStack.length - 1] = { kind: 'snapshot', snapshot: applyPatch(prev, top.undoPatch), label: top.label };
      return;
    }
    const { patch } = change;
    top.undoPatch = mergePatches(invertPatch(prev, patch), top.undoPatch);
    top.redoPatch = mergePatches(top.redoPatch, patch);
    if (seq !== undefined) {
      for (const key of patchRowKeys(patch)) if (!top.writtenAt?.has(key)) top.writtenAt?.set(key, seq);
    }
    return;
  }
  const label = explicitLabel ?? describeChange(prev, next, changed);
  if (change.kind !== 'patch') {
    pushUndoEntry({ kind: 'snapshot', snapshot: prev, label });
    return;
  }
  const { patch } = change;
  pushUndoEntry({
    kind: 'patch', undoPatch: invertPatch(prev, patch), redoPatch: patch, label,
    ...(seq === undefined ? {} : { writtenAt: writtenAt(patch, seq) }),
  });
}

function commitMutation(
  change: SnapshotChange,
  batchId: string | null,
  set: SetState,
  explicitLabel?: string,
): AppSnapshot {
  const prev = snapshotMirror;
  let next: AppSnapshot;
  if (change.kind === 'patch') {
    if (!prev) throw new Error('Snapshot not loaded before mutatePatch call');
    next = applyPatch(prev, change.patch);
  } else {
    next = change.snapshot;
  }

  // Backup recovery replaces the database and revokes all previous media grants.
  if (change.kind === 'recovery') clearHistory();
  else if (prev) recordEdit(prev, next, change, batchId, explicitLabel);
  snapshotMirror = next;
  set({ snapshot: next, ...historyState() });
  return next;
}

// ─── Session changes ────────────────────────────────────────────────
//
// In a session the host numbers every committed change, and this store applies
// each one once, in that order, as main reports it. A write's own result only
// says which number it got: its undo step is claimed from the change already
// applied under that number.

type SetState = (partial: Partial<AppStoreState>) => void;
interface AppliedChange { before: AppSnapshot; after: AppSnapshot; patch: SnapshotPatch; edited: RowKey[] }
interface ProjectRead { reset: AppSnapshot | null; patches: SnapshotPatch[] }

const CLAIM_LIMIT = 256;
const CHANGE_ARRIVAL_TIMEOUT_MS = 10_000;

let sessionPhase: SessionState['phase'] | 'unknown' = 'unknown';
let sessionId: string | null = null;
let sessionEpoch: number | null = null;
let appliedSeq: number | null = null;
/** This machine shows a copy of someone else's project, so leaving means reading its own again. */
let showsCopy = false;
let awaitingCopy = false;
/** Bumped when the database behind the mirror, or its numbering, becomes a different one. */
let projectGeneration = 0;
/** See `AppStoreState.project`. Unlike the generation, it says whether an edit still belongs here. */
let project = 0;
/** The next copy to arrive is of a project not shown yet, rather than a fresh one of the same. */
let copyIsNew = false;
/** The session is over, but its project stays on screen until this machine's own has been read. */
let ownProjectUnread = false;
let dropTold = false;
/** Slide elements deleted in this session, except by this window's own writes once those are claimed. */
const removedByOthers = new Set<Id>();
/** Deleted elements that had unsaved edits here, until it is known whose deletion it was. */
const lostEdits = new Set<Id>();
let isStoreBusy = false;
const earlyChanges = new Map<number, SnapshotPatch>();
/** Applied changes no write has claimed: other operators' work, or this one's with its result still on the way. */
const unclaimed = new Map<number, AppliedChange>();
/** Latest change per row among those too old to be claimed. */
const settledByOthers = new Map<RowKey, number>();
const seqWaiters = new Set<{ seq: number; resolve: (arrived: boolean) => void; reject: (error: Error) => void }>();
const seqListeners = new Set<() => void>();
/** Reads in progress. What arrives meanwhile is replayed over the result, which may predate it. */
const projectReads = new Set<ProjectRead>();

/** The last content change applied from the session's order, or null before the first one and outside a session. */
export const getAppliedSessionSeq = (): number | null => appliedSeq;

export function subscribeAppliedSessionSeq(listener: () => void): () => void {
  seqListeners.add(listener);
  return () => { seqListeners.delete(listener); };
}

/**
 * Whether the project on screen includes the session's change `seq`. A project
 * read directly from the session's database, as after a window reload, has no
 * number yet and counts as current.
 */
export function hasSessionContent(seq: number): boolean {
  if (appliedSeq !== null) return appliedSeq >= seq;
  return sessionPhase === 'active' && !awaitingCopy && snapshotMirror !== null;
}

function writtenAt(patch: SnapshotPatch, seq: number): Map<RowKey, number> {
  return new Map(patchRowKeys(patch).map((key) => [key, seq]));
}

const writesAreNumbered = () => sessionPhase === 'active' || appliedSeq !== null;

function clearHistory() {
  historyClears += 1;
  undoStack.length = 0;
  redoStack = [];
  lastBatchId = null;
}

function rowsChangedByOthers(since: Map<RowKey, number> | undefined): ReadonlySet<RowKey> {
  const rows = new Set<RowKey>();
  if (!since || since.size === 0) return rows;
  const start = Math.min(...since.values());
  const add = (key: RowKey, seq: number) => { if (seq > (since.get(key) ?? start)) rows.add(key); };
  for (const [key, seq] of settledByOthers) add(key, seq);
  for (const [seq, change] of unclaimed) {
    if (seq > start) for (const key of change.edited) add(key, seq);
  }
  return rows;
}

const PROJECT_CHANGED = 'The project changed, so the last edit was not saved.';

/** Tells the operator, once per change of project, that something they did in the last one is gone. */
export function tellEditDropped(): void {
  if (dropTold) return;
  dropTold = true;
  notifySession(PROJECT_CHANGED);
}

/** Tells the operator, once, when any of these elements they were editing was deleted by someone else. */
export function tellEditRemoved(elementIds: readonly Id[]): void {
  for (const id of elementIds) if (removedByOthers.has(id)) lostEdits.add(id);
  if (lostEdits.size > 0) queueMicrotask(reportLostEdits);
}

function reportLostEdits() {
  // The deletion may be this window's own, whose write has yet to claim it.
  if (isStoreBusy) return;
  const lost = [...lostEdits].filter((id) => removedByOthers.delete(id));
  lostEdits.clear();
  if (lost.length > 0) notifySession('Another operator deleted what you were editing.');
}

function openOtherProject() {
  project += 1;
  dropTold = false;
  removedByOthers.clear();
  lostEdits.clear();
}

function requireProject(begunOn: number) {
  if (begunOn === project) return;
  const error = new Error(PROJECT_CHANGED);
  tellEditDropped();
  markErrorShown(error);
  throw error;
}

/** For work done in steps: the result throws once the project it was begun on is no longer the one open. */
export function holdProject(): () => void {
  const begunOn = project;
  return () => requireProject(begunOn);
}

/** What was done to the old project's rows while its replacement was being read is no edit of the new one. */
function ownProjectRead() {
  if (!ownProjectUnread) return;
  ownProjectUnread = false;
  project += 1;
}

function startNumbering(epoch: number | null, seq: number | null) {
  if (sessionEpoch !== epoch || epoch === null) {
    projectGeneration += 1;
    for (const waiter of seqWaiters) waiter.reject(new Error('The session changed while this was being saved'));
    seqWaiters.clear();
  }
  sessionEpoch = epoch;
  appliedSeq = seq;
  unclaimed.clear();
  settledByOthers.clear();
  clearHistory();
}

function announceSeq() {
  for (const waiter of seqWaiters) {
    if (appliedSeq === null || waiter.seq > appliedSeq) continue;
    seqWaiters.delete(waiter);
    waiter.resolve(true);
  }
  for (const listener of seqListeners) listener();
}

function applyNextChanges() {
  for (let seq = (appliedSeq ?? 0) + 1; earlyChanges.has(seq); seq += 1) {
    const incoming = earlyChanges.get(seq)!;
    earlyChanges.delete(seq);
    appliedSeq = seq;
    for (const read of projectReads) read.patches.push(incoming);
    if (!snapshotMirror) continue;
    const before = snapshotMirror;
    const after = applyPatch(before, incoming);
    snapshotMirror = after;
    const patch = onlyChangedRows(before, incoming);
    for (const id of patch.deletes.slideElements ?? []) removedByOthers.add(id);
    for (const element of patch.upserts.slideElements ?? []) removedByOthers.delete(element.id);
    unclaimed.set(seq, { before, after, patch, edited: editedRowKeys(before, patch) });
    if (unclaimed.size <= CLAIM_LIMIT) continue;
    const [oldest, change] = unclaimed.entries().next().value!;
    unclaimed.delete(oldest);
    for (const key of change.edited) settledByOthers.set(key, oldest);
  }
}

/** False when the change never came. Rejects when the session it was numbered in is over. */
function waitForSeq(seq: number): Promise<boolean> {
  if (appliedSeq !== null && appliedSeq >= seq) return Promise.resolve(true);
  return new Promise<boolean>((resolve, reject) => {
    const waiter = { seq, resolve, reject };
    seqWaiters.add(waiter);
    setTimeout(() => {
      if (seqWaiters.delete(waiter)) resolve(false);
    }, CHANGE_ARRIVAL_TIMEOUT_MS);
  });
}

function startProjectRead(): ProjectRead {
  const read: ProjectRead = { reset: null, patches: [] };
  projectReads.add(read);
  return read;
}

const finishProjectRead = (read: ProjectRead, loaded: AppSnapshot) => read.patches.reduce(applyPatch, read.reset ?? loaded);

/** Replaces the mirror with the database's own state. Runs inside the write queue, so no write is lost between. */
async function rereadProject(set: SetState): Promise<void> {
  const read = startProjectRead();
  try {
    snapshotMirror = finishProjectRead(read, await readProject());
    ownProjectRead();
    set({ snapshot: snapshotMirror, project, snapshotLoadError: null, ...historyState() });
  } catch (error) {
    if (read.reset) return;
    console.error('[AppStore] Failed to reload the project:', error);
    snapshotMirror = null;
    set({ snapshot: null, snapshotLoadError: readableError(error), statusText: 'Failed to load data' });
  } finally {
    projectReads.delete(read);
  }
}

/** Waits until a write's change has been applied, then takes it out of the unclaimed ones. */
async function claimChange(patch: SnapshotPatch, set: SetState): Promise<AppliedChange | undefined> {
  // Only committed writes are numbered, and one that changed nothing commits nothing.
  if (isEmptyPatch(patch)) return undefined;
  if (!await waitForSeq(patch.version)) {
    // Changes went missing. Start again from the database, which has them.
    earlyChanges.clear();
    startNumbering(sessionEpoch, null);
    await rereadProject(set);
    return undefined;
  }
  const change = unclaimed.get(patch.version);
  unclaimed.delete(patch.version);
  for (const id of change?.patch.deletes.slideElements ?? []) removedByOthers.delete(id);
  return change;
}

async function settleWrite(
  change: SnapshotChange,
  startedIn: number,
  batchId: string | null,
  set: SetState,
  label?: string,
): Promise<AppSnapshot> {
  if (startedIn !== projectGeneration) {
    // It was saved, but to a project that is no longer numbered, or shown, the same way.
    await rereadProject(set);
  } else if (!writesAreNumbered()) {
    return commitMutation(change, batchId, set, label);
  } else if (change.kind === 'patch') {
    const applied = await claimChange(change.patch, set);
    if (applied) {
      recordEdit(applied.before, applied.after, { kind: 'patch', patch: applied.patch }, batchId, label, change.patch.version);
      set(historyState());
    }
  }
  if (!snapshotMirror) throw new Error('Project snapshot is not loaded');
  return snapshotMirror;
}

function syncHistoryFlags(set: SetState) {
  set(historyState());
}

function guardDerivativePatch(snapshot: AppSnapshot, patch: SnapshotPatch): SnapshotPatch | null {
  const currentById = new Map(snapshot.mediaAssets.map((asset) => [asset.id, asset]));
  if (writesAreNumbered()) {
    // The row may be older than changes already applied. Only the thumbnail is this machine's own.
    const mediaAssets = (patch.upserts.mediaAssets ?? []).flatMap((asset) => {
      const current = currentById.get(asset.id);
      return current?.src === asset.src ? [{ ...current, thumbnailSrc: asset.thumbnailSrc }] : [];
    });
    return mediaAssets.length > 0 ? { version: patch.version, upserts: { mediaAssets }, deletes: {} } : null;
  }
  if (!patch.upserts.mediaAssets && !patch.deletes.mediaAssets) return patch;

  let nextUpserts = patch.upserts;
  let nextDeletes = patch.deletes;

  if (patch.upserts.mediaAssets) {
    const filtered = patch.upserts.mediaAssets.filter((asset) => {
      const current = currentById.get(asset.id);
      return current?.src === asset.src;
    });
    if (filtered.length !== patch.upserts.mediaAssets.length) {
      nextUpserts = { ...nextUpserts };
      if (filtered.length > 0) nextUpserts.mediaAssets = filtered;
      else delete nextUpserts.mediaAssets;
    }
  }

  if (patch.deletes.mediaAssets && patch.deletes.mediaAssets.length > 0) {
    nextDeletes = { ...nextDeletes, mediaAssets: [] };
  }

  const guarded = nextUpserts === patch.upserts && nextDeletes === patch.deletes
    ? patch
    : { ...patch, upserts: nextUpserts, deletes: nextDeletes };
  return isEmptyPatch(guarded) ? null : guarded;
}

function applyLocalPatch(
  snapshot: AppSnapshot,
  patch: SnapshotPatch,
  source: LocalPatchSource,
  previousSrc?: string,
  whenReceived: AppSnapshot | null = null,
): AppSnapshot {
  if (source === 'derivative') {
    const guarded = guardDerivativePatch(snapshot, patch);
    return guarded ? applyPatch(snapshot, guarded) : snapshot;
  }

  let next = snapshot;
  for (const adopted of patch.upserts.mediaAssets ?? []) {
    // A replacement or deletion may already have committed. Use the source
    // main copied, falling back to the pre-queue row for older progress events.
    const observed = (whenReceived ?? snapshot).mediaAssets.find((asset) => asset.id === adopted.id);
    const original = previousSrc ?? (observed && observed.updatedAt <= adopted.updatedAt ? observed.src : null);
    if (!original || original === adopted.src) continue;
    next = rebaseMediaRows(next, original, adopted, patch.upserts);

    // Adoption has no undo step of its own. Earlier entries must retain the
    // managed source when a user undoes or redoes an unrelated edit.
    const rebasePatch = (entry: SnapshotPatch): SnapshotPatch => ({
      ...entry, upserts: rebaseMediaRows(entry.upserts, original, adopted),
    });
    for (const entry of [...undoStack, ...redoStack]) {
      if (entry.kind === 'snapshot') {
        entry.snapshot = rebaseMediaRows(entry.snapshot, original, adopted);
      } else {
        entry.undoPatch = rebasePatch(entry.undoPatch);
        entry.redoPatch = rebasePatch(entry.redoPatch);
      }
    }
  }
  return next;
}

function enqueueStoreWork<T>(work: () => Promise<T>): Promise<T> {
  const run = async () => {
    isStoreBusy = true;
    try {
      return await work();
    } finally {
      isStoreBusy = false;
      reportLostEdits();
    }
  };
  const queued = mutateQueue.then(run, run);
  mutateQueue = queued.then(() => undefined, () => undefined);
  return queued;
}

const historyStack = (direction: 'undo' | 'redo') => (direction === 'undo' ? undoStack : redoStack);

// Preview URLs are short-lived grants. Only the live asset can supply a
// current grant, and only if replay keeps its source.
function withCurrentThumbnails<T extends SnapshotPatch['upserts']>(rows: T, current: AppSnapshot): T {
  if (!rows.mediaAssets?.length) return rows;
  const assets = new Map(current.mediaAssets.map((asset) => [asset.id, asset]));
  const mediaAssets = rows.mediaAssets.map((asset) => {
    const live = assets.get(asset.id);
    const thumbnailSrc = live?.src === asset.src ? live.thumbnailSrc : undefined;
    if (asset.thumbnailSrc === thumbnailSrc) return asset;
    const next = { ...asset };
    if (thumbnailSrc === undefined) delete next.thumbnailSrc;
    else next.thumbnailSrc = thumbnailSrc;
    return next;
  });
  return { ...rows, mediaAssets };
}

/** Main answers with the database's own words, but only as text. */
function refusedByDatabase(error: unknown): boolean {
  return /\bconstraint\b/i.test(readableError(error));
}

/**
 * Refusals from main/session that end by themselves: something is live, or the host cannot be reached.
 * If the host did save a change before it was lost, that change comes back as another operator's, and
 * the undo is then skipped instead of being applied twice.
 */
const refusedForNow = (error: unknown) => isPassingRefusal(readableError(error));

/**
 * Says a failure once: main's own sentence as a notice in a session, and outside one as a notification next to
 * `fallback` in the status bar. What the database refuses has no reason an operator could use.
 */
function reportFailure(error: unknown, inSession: boolean, fallback: string, action: string, set: SetState) {
  if (refusedByDatabase(error)) {
    set({ statusText: fallback });
    return;
  }
  if (!(inSession || refusedForNow(error))) {
    set({ statusText: fallback });
    reportCastError(action, error);
    markErrorShown(error);
    return;
  }
  notifySession(readableError(error));
  markErrorShown(error);
}

/**
 * Pops one entry off the `direction` stack, applies it in main and to the
 * mirror, and pushes its counterpart onto the opposite stack. A failed step
 * puts the entry back so the user can retry, unless it can never succeed.
 */
async function stepHistory(direction: 'undo' | 'redo', set: SetState): Promise<void> {
  const opposite = direction === 'undo' ? 'redo' : 'undo';
  const label = direction === 'undo' ? 'Undo' : 'Redo';
  const begunOn = project;
  await enqueueStoreWork(async () => {
    // The step it was meant for went with the project's history.
    if (begunOn !== project) return;
    const target = historyStack(direction).at(-1);
    const current = snapshotMirror;
    if (!target || !current) {
      syncHistoryFlags(set);
      return;
    }
    if (!canStep(target, direction)) {
      set({ statusText: `${label} unavailable while output is live` });
      syncHistoryFlags(set);
      return;
    }
    const startedIn = projectGeneration;
    const clearsBefore = historyClears;
    const numbered = writesAreNumbered();
    const skipped = () => set({ statusText: `${label} skipped, the project has changed since` });
    const batchBefore = lastBatchId;
    historyStack(direction).pop();
    lastBatchId = null;
    try {
      let counterpart: HistoryEntry | null = { kind: 'snapshot', snapshot: current, label: target.label };
      if (target.kind === 'snapshot') {
        const nextSnapshot = withCurrentThumbnails(target.snapshot, current);
        await castApi.restoreFromSnapshot(nextSnapshot);
        if (startedIn === projectGeneration) snapshotMirror = nextSnapshot;
      } else {
        const saved = stepPatch(target, direction, current);
        if (isEmptyPatch(saved)) {
          skipped();
          return;
        }
        const patch = { ...saved, upserts: withCurrentThumbnails(saved.upserts, current) };
        const committed = await castApi.applySnapshotPatch(patch);
        counterpart = target;
        if (startedIn === projectGeneration && numbered) {
          const applied = await claimChange(committed, set);
          const inverse = applied && invertPatch(applied.before, applied.patch);
          counterpart = applied && inverse ? {
            kind: 'patch', label: target.label, writtenAt: writtenAt(applied.patch, committed.version),
            undoPatch: direction === 'undo' ? applied.patch : inverse,
            redoPatch: direction === 'undo' ? inverse : applied.patch,
          } : null;
        } else if (startedIn === projectGeneration) {
          snapshotMirror = applyPatch(current, patch);
        }
      }
      if (startedIn !== projectGeneration) {
        await rereadProject(set);
        return;
      }
      if (counterpart) historyStack(opposite).push(counterpart);
      if (historyStack(opposite).length > UNDO_STACK_LIMIT) historyStack(opposite).shift();
      set({ snapshot: snapshotMirror });
    } catch (error) {
      console.error(`[AppStore] ${label} failed:`, error);
      if (refusedByDatabase(error)) {
        skipped();
        return;
      }
      reportFailure(error, numbered, `${label} failed`, label, set);
      // In a session anything else may have gone through all the same, or be refused every time.
      if ((numbered && !refusedForNow(error)) || clearsBefore !== historyClears) return;
      historyStack(direction).push(target);
      lastBatchId = batchBefore;
    } finally {
      syncHistoryFlags(set);
    }
  });
}

async function flushDeferredLocalPatches(set: SetState): Promise<AppSnapshot | null> {
  if (!snapshotMirror || deferredLocalPatches.length === 0) return snapshotMirror;
  let next = snapshotMirror;
  const pending = deferredLocalPatches;
  deferredLocalPatches = [];
  for (const { patch, source, previousSrc } of pending) {
    next = applyLocalPatch(next, patch, source, previousSrc);
  }
  snapshotMirror = next;
  set({ snapshot: next, ...historyState() });
  return next;
}

// ─── Store ─────────────────────────────────────────────────────────

const initialThemeMode = readStoredThemeMode();
const initialSystemPref = readSystemPref();

export const useAppStore = create<AppStoreState>()((set, get) => ({
  snapshot: null,
  project,
  isLoadingSnapshot: true,
  snapshotLoadError: null,
  isRunningOperation: false,
  operationText: null,
  statusText: 'Ready',
  statusSeq: 0,
  statusTextSource: 'default',
  canUndo: false,
  canRedo: false,
  undoLabel: 'Undo',
  redoLabel: 'Redo',
  themeMode: initialThemeMode,
  systemPref: initialSystemPref,
  resolvedTheme: resolveTheme(initialThemeMode, initialSystemPref),
  ndiDiagnostics: null,
  ndiOutputConfigs: createDefaultNdiOutputConfigs(),
  ndiOutputState: ndiOutputRecord(() => false),
  ndiSwitchFailure: null,

  mutate: (action, begunOn = project) => {
    const run = async () => {
      requireProject(begunOn);
      const startedIn = projectGeneration;
      const numbered = writesAreNumbered();
      try {
        return await settleWrite({ kind: 'snapshot', snapshot: await action() }, startedIn, null, set);
      } catch (error) {
        console.error('[AppStore] Mutation failed:', error);
        reportFailure(error, numbered, 'Operation failed', 'Save changes', set);
        throw error;
      }
    };
    return enqueueStoreWork(run);
  },

  mutatePatch: (action, history) => {
    const begunOn = history?.project ?? project;
    const run = async (): Promise<AppSnapshot> => {
      requireProject(begunOn);
      const startedIn = projectGeneration;
      const numbered = writesAreNumbered();
      try {
        return await settleWrite({ kind: 'patch', patch: await action() }, startedIn, history?.batchId ?? null, set, history?.label);
      } catch (error) {
        console.error('[AppStore] Patch mutation failed:', error);
        if (history?.callerShowsFailure) set({ statusText: 'Operation failed' });
        else reportFailure(error, numbered, 'Operation failed', history?.action ?? 'Save changes', set);
        throw error;
      }
    };
    return enqueueStoreWork(run);
  },

  mutateWithResult: (action, batchId, begunOn = project) => enqueueStoreWork(async () => {
    if (begunOn !== null) requireProject(begunOn);
    if (!snapshotMirror) throw new Error('Project snapshot is not loaded');
    const startedIn = projectGeneration;
    const { result, change } = await action(snapshotMirror);
    if (change) await settleWrite(change, startedIn, batchId, set);
    return result;
  }),

  applyPatchLocally: (patch, source = 'derivative', previousSrc) => {
    const whenReceived = source === 'library' && !previousSrc ? snapshotMirror : null;
    return enqueueStoreWork(async () => {
      if (!snapshotMirror) {
        deferredLocalPatches.push({ patch, source, previousSrc });
        return null;
      }
      const next = applyLocalPatch(snapshotMirror, patch, source, previousSrc, whenReceived);
      if (next === snapshotMirror) return snapshotMirror;
      snapshotMirror = next;
      set({ snapshot: next, ...historyState() });
      return next;
    });
  },

  undo: () => stepHistory('undo', set),

  redo: () => stepHistory('redo', set),

  handleSessionState: (state) => {
    const previous = sessionPhase;
    sessionPhase = state.phase;
    if (state.phase === 'joining') copyIsNew = true;
    else if (state.phase === 'off' || isSessionHost(state)) copyIsNew = false;
    if (state.phase === 'active' && (previous !== 'active' || sessionId !== state.sessionId)) {
      const copying = previous === 'joining' && isSessionClient(state);
      awaitingCopy = copying && appliedSeq === null;
      // A window that opens mid-session on its host shows a copy only if that machine took over, which raises the epoch.
      showsCopy = previous === 'unknown' && !(isSessionHost(state) && state.epoch === 1);
      if (previous === 'active') openOtherProject();
      sessionId = state.sessionId;
      if (appliedSeq === null) projectGeneration += 1;
      clearHistory();
      set({ project, ...historyState() });
    }
    if (state.phase === 'active' && sessionEpoch !== null && state.epoch > sessionEpoch) {
      // Someone took over. Their machine carries on with the copy it has; everyone else is sent a new one.
      earlyChanges.clear();
      startNumbering(state.epoch, null);
      awaitingCopy = isSessionClient(state);
      syncHistoryFlags(set);
    }
    if (isSessionHost(state)) awaitingCopy = false;
    if (isSessionClient(state)) showsCopy = true;
    if (state.phase === 'off' && (previous === 'active' || appliedSeq !== null)) {
      const leaves = showsCopy || previous === 'joining';
      const reread = leaves || earlyChanges.size > 0 || seqWaiters.size > 0;
      earlyChanges.clear();
      startNumbering(null, null);
      sessionId = null;
      showsCopy = false;
      awaitingCopy = false;
      if (leaves) {
        openOtherProject();
        ownProjectUnread = true;
      }
      if (reread) {
        // A first load still running may be reading the copy.
        snapshotInactivityWatchdog?.dispose();
        snapshotInactivityWatchdog = null;
        set({ isLoadingSnapshot: false, project });
        void enqueueStoreWork(() => rereadProject(set));
      }
      syncHistoryFlags(set);
      announceSeq();
    }
  },

  handleSessionProject: (change) => {
    if (change.kind === 'reset') {
      for (const read of projectReads) Object.assign(read, { reset: change.snapshot, patches: [] });
      const before = snapshotMirror;
      snapshotMirror = change.snapshot;
      if (copyIsNew) {
        openOtherProject();
      } else if (sessionPhase === 'active' && before) {
        const kept = new Set(change.snapshot.slideElements.map((element) => element.id));
        for (const element of before.slideElements) if (!kept.has(element.id)) removedByOthers.add(element.id);
      }
      copyIsNew = false;
      ownProjectUnread = false;
      startNumbering(change.epoch, change.seq);
      awaitingCopy = false;
      for (const seq of earlyChanges.keys()) if (seq <= change.seq) earlyChanges.delete(seq);
    } else {
      if (sessionEpoch !== null && change.epoch < sessionEpoch) return;
      // The copy comes first; anything before it belongs to no project shown here.
      const unnumbered = appliedSeq === null && sessionEpoch === null;
      if (unnumbered && (sessionPhase === 'off' || sessionPhase === 'joining' || awaitingCopy)) return;
      awaitingCopy = false;
      if (appliedSeq === null || change.epoch !== sessionEpoch) {
        // The first change since hosting began or this window opened, or since this machine took over.
        earlyChanges.clear();
        if (sessionEpoch === null || change.epoch === sessionEpoch) {
          sessionEpoch = change.epoch;
          appliedSeq = change.seq - 1;
        } else {
          startNumbering(change.epoch, change.seq - 1);
        }
      }
      if (change.seq <= appliedSeq!) return;
      earlyChanges.set(change.seq, change.patch);
    }
    applyNextChanges();
    set({ snapshot: snapshotMirror, project, ...historyState(), ...(change.kind === 'reset' ? { snapshotLoadError: null } : {}) });
    announceSeq();
  },

  setHistoryGuard: (guard) => {
    historyGuard = guard;
    syncHistoryFlags(set);
  },

  runOperation: async <T,>(text: string, action: () => Promise<T>) => {
    operationDepth += 1;
    set({ operationText: text, isRunningOperation: true });
    try {
      return await action();
    } finally {
      operationDepth = Math.max(0, operationDepth - 1);
      if (operationDepth === 0) {
        set({ isRunningOperation: false, operationText: null });
      }
    }
  },

  setStatusText: (text) => set((state) => ({ statusText: text, statusSeq: state.statusSeq + 1, statusTextSource: 'default' })),

  setMediaDerivativeStatusText: (text) => {
    const state = get();
    if (text) {
      if (state.isRunningOperation || state.statusTextSource === 'persistence') return;
      set({ statusText: text, statusTextSource: 'media-derivatives' });
      return;
    }
    if (state.statusTextSource === 'media-derivatives') {
      set({ statusText: 'Ready', statusTextSource: 'default' });
    }
  },

  handlePersistenceProgress: (progress) => {
    snapshotInactivityWatchdog?.reset();
    if (progress.operation === 'restoreProjectBackup') {
      if (progress.phase === 'complete') {
        if (get().statusTextSource === 'persistence') {
          set({ statusText: 'Ready', statusTextSource: 'default' });
        }
        return;
      }
      set({ statusText: 'Restoring project', statusTextSource: 'persistence' });
    } else if (get().isLoadingSnapshot) {
      set({ statusText: 'Loading project data', statusTextSource: 'persistence' });
    }
  },

  retrySnapshotLoad: async () => {
    set({ isLoadingSnapshot: true, snapshotLoadError: null });
    let rejectForInactivity!: (error: Error) => void;
    const inactivity = new Promise<AppSnapshot>((_, reject) => {
      rejectForInactivity = reject;
    });
    const watchdog = createSnapshotInactivityWatchdog(() => {
      rejectForInactivity(new Error('Timed out while loading project data.'));
    });
    snapshotInactivityWatchdog?.dispose();
    snapshotInactivityWatchdog = watchdog;
    const read = startProjectRead();
    try {
      const loaded = await Promise.race<AppSnapshot>([
        readProject(),
        inactivity,
      ]);
      await enqueueStoreWork(async () => {
        // A remount can start a second load before the first returns. Only
        // the current load may consume patches deferred during startup.
        if (snapshotInactivityWatchdog !== watchdog) return;
        snapshotMirror = finishProjectRead(read, loaded);
        ownProjectRead();
        await flushDeferredLocalPatches(set);
        set({ snapshot: snapshotMirror, project, statusText: 'Ready', statusTextSource: 'default' });
      });
    } catch (error) {
      if (snapshotInactivityWatchdog !== watchdog || read.reset) return;
      const message = readableError(error);
      console.error('[AppStore] Failed to load snapshot:', error);
      snapshotMirror = null;
      deferredLocalPatches = [];
      set({
        snapshot: null,
        snapshotLoadError: message,
        statusText: 'Failed to load data',
        statusTextSource: 'default',
      });
    } finally {
      projectReads.delete(read);
      watchdog.dispose();
      if (snapshotInactivityWatchdog === watchdog) {
        snapshotInactivityWatchdog = null;
        set({ isLoadingSnapshot: false });
      }
    }
  },

  setThemeMode: (mode) => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    }
    const pref = get().systemPref;
    set({ themeMode: mode, resolvedTheme: resolveTheme(mode, pref) });
  },

  setSystemPref: (pref) => {
    const mode = get().themeMode;
    set({ systemPref: pref, resolvedTheme: resolveTheme(mode, pref) });
  },

  setNdiDiagnostics: (diagnostics) => set({ ndiDiagnostics: diagnostics }),
  setNdiOutputConfigsState: (configs) => set({ ndiOutputConfigs: configs }),
  setNdiOutputStateValue: (value) => set({ ndiOutputState: value }),

  setNdiOutputEnabled: async (name, enabled) => {
    try {
      const next = await castApi.setNdiOutputEnabled(name, enabled);
      set({ ndiOutputState: next, ndiSwitchFailure: next[name] === enabled ? null : { name, enabled, error: null } });
    } catch (error) {
      console.error('[AppStore] Failed to update output state:', error);
      set({ statusText: `Failed to toggle ${name} output`, ndiSwitchFailure: { name, enabled, error: String(error) } });
      throw error;
    }
  },

  updateNdiOutputConfig: (name, config) => {
    void castApi
      .updateNdiOutputConfig(name, config)
      .then((next) => set({ ndiOutputConfigs: next }))
      .catch((error) => {
        console.error('[AppStore] Failed to update output config:', error);
        set({ statusText: `Failed to update ${name} config` });
      });
  },
}));

// Re-export shallow helper so callers don't import from zustand directly.
export { useShallow };
