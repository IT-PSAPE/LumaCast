import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { createDefaultNdiOutputConfigs, ndiOutputRecord } from '@lumacast/protocol';
import {
  applyPatch,
  invertPatch,
  type SnapshotPatch,
} from '@lumacast/protocol';
import type { AppSnapshot, NdiDiagnostics, NdiOutputConfig, NdiOutputConfigMap, NdiOutputName, NdiOutputState, PersistenceProgress } from '@lumacast/protocol';
import type { ThemeMode } from '../types/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { rebaseMediaRows } from './media-library-adoption';

// ─── Types ──────────────────────────────────────────────────────────

export type HistoryEntry =
  | { kind: 'snapshot'; snapshot: AppSnapshot }
  | { kind: 'patch'; undoPatch: SnapshotPatch; redoPatch: SnapshotPatch };

type SnapshotChange =
  | { kind: 'snapshot' | 'recovery'; snapshot: AppSnapshot }
  | { kind: 'patch'; patch: SnapshotPatch };

type LocalPatchSource = 'derivative' | 'library';

const UNDO_STACK_LIMIT = 50;

export interface AppStoreState {
  // Snapshot
  snapshot: AppSnapshot | null;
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
  // Theme
  themeMode: ThemeMode;
  systemPref: 'light' | 'dark';
  resolvedTheme: 'light' | 'dark';
  // NDI
  ndiDiagnostics: NdiDiagnostics | null;
  ndiOutputConfigs: NdiOutputConfigMap;
  ndiOutputState: NdiOutputState;

  // Actions
  mutate: (action: () => Promise<AppSnapshot>) => Promise<AppSnapshot>;
  mutatePatch: (action: () => Promise<SnapshotPatch>) => Promise<AppSnapshot>;
  mutateWithResult: <T>(
    action: (current: AppSnapshot) => Promise<{ result: T; change?: SnapshotChange }>,
    batchId: string | null,
  ) => Promise<T>;
  applyPatchLocally: (patch: SnapshotPatch, source?: LocalPatchSource, previousSrc?: string) => Promise<AppSnapshot | null>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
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
  if (typeof window === 'undefined') return 'dark';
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

// Only adjacent writes carrying the same batch id share an undo step.
// Publishing the first entry immediately keeps undo available while the
// agent waits for permission, and any intervening user edit starts a new run.
let lastBatchId: string | null = null;

function commitMutation(
  change: SnapshotChange,
  batchId: string | null,
  set: (partial: Partial<AppStoreState>) => void,
): AppSnapshot {
  const prev = snapshotMirror;
  let next: AppSnapshot;
  if (change.kind === 'patch') {
    if (!prev) throw new Error('Snapshot not loaded before mutatePatch call');
    next = applyPatch(prev, change.patch);
  } else {
    next = change.snapshot;
  }

  if (change.kind === 'recovery') {
    // Backup recovery replaces the database and revokes all previous media grants.
    undoStack.length = 0;
    redoStack = [];
    lastBatchId = null;
  } else if (prev) {
    if (batchId === null && change.kind === 'patch') {
      pushUndoEntry({ kind: 'patch', undoPatch: invertPatch(prev, change.patch), redoPatch: change.patch });
    } else if (batchId === null || batchId !== lastBatchId) {
      pushUndoEntry({ kind: 'snapshot', snapshot: prev });
    }
    lastBatchId = batchId;
  }
  snapshotMirror = next;
  set({ snapshot: next, canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
  return next;
}

function syncHistoryFlags(set: (partial: Partial<AppStoreState>) => void) {
  set({ canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
}

function isNoopDerivativePatch(patch: SnapshotPatch): boolean {
  return Object.values(patch.upserts).every((rows) => rows === undefined || rows.length === 0)
    && Object.values(patch.deletes).every((ids) => ids === undefined || ids.length === 0);
}

function guardDerivativePatch(snapshot: AppSnapshot, patch: SnapshotPatch): SnapshotPatch | null {
  if (!patch.upserts.mediaAssets && !patch.deletes.mediaAssets) return patch;

  const currentById = new Map(snapshot.mediaAssets.map((asset) => [asset.id, asset]));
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
  return isNoopDerivativePatch(guarded) ? null : guarded;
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
  const queued = mutateQueue.then(work, work);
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

/**
 * Pops one entry off the `direction` stack, applies it in main and to the
 * mirror, and pushes its counterpart onto the opposite stack. A failed step
 * puts the entry back so the user can retry.
 */
async function stepHistory(direction: 'undo' | 'redo', set: (partial: Partial<AppStoreState>) => void): Promise<void> {
  const opposite = direction === 'undo' ? 'redo' : 'undo';
  const label = direction === 'undo' ? 'Undo' : 'Redo';
  await enqueueStoreWork(async () => {
    const target = historyStack(direction).pop();
    const current = snapshotMirror;
    if (!target || !current) {
      syncHistoryFlags(set);
      return;
    }
    try {
      let nextSnapshot: AppSnapshot;
      if (target.kind === 'patch') {
        const saved = direction === 'undo' ? target.undoPatch : target.redoPatch;
        const patch = { ...saved, upserts: withCurrentThumbnails(saved.upserts, current) };
        nextSnapshot = applyPatch(current, patch);
        await castApi.applySnapshotPatch(patch);
      } else {
        nextSnapshot = withCurrentThumbnails(target.snapshot, current);
        await castApi.restoreFromSnapshot(nextSnapshot);
      }
      historyStack(opposite).push(target.kind === 'patch' ? target : { kind: 'snapshot', snapshot: current });
      if (historyStack(opposite).length > UNDO_STACK_LIMIT) historyStack(opposite).shift();
      lastBatchId = null;
      snapshotMirror = nextSnapshot;
      set({ snapshot: nextSnapshot });
    } catch (error) {
      historyStack(direction).push(target);
      console.error(`[AppStore] ${label} failed:`, error);
      set({ statusText: `${label} failed` });
    } finally {
      syncHistoryFlags(set);
    }
  });
}

async function flushDeferredLocalPatches(set: (partial: Partial<AppStoreState>) => void): Promise<AppSnapshot | null> {
  if (!snapshotMirror || deferredLocalPatches.length === 0) return snapshotMirror;
  let next = snapshotMirror;
  const pending = deferredLocalPatches;
  deferredLocalPatches = [];
  for (const { patch, source, previousSrc } of pending) {
    next = applyLocalPatch(next, patch, source, previousSrc);
  }
  snapshotMirror = next;
  set({ snapshot: next });
  return next;
}

// ─── Store ─────────────────────────────────────────────────────────

const initialThemeMode = readStoredThemeMode();
const initialSystemPref = readSystemPref();

export const useAppStore = create<AppStoreState>()((set, get) => ({
  snapshot: null,
  isLoadingSnapshot: true,
  snapshotLoadError: null,
  isRunningOperation: false,
  operationText: null,
  statusText: 'Ready',
  statusSeq: 0,
  statusTextSource: 'default',
  canUndo: false,
  canRedo: false,
  themeMode: initialThemeMode,
  systemPref: initialSystemPref,
  resolvedTheme: resolveTheme(initialThemeMode, initialSystemPref),
  ndiDiagnostics: null,
  ndiOutputConfigs: createDefaultNdiOutputConfigs(),
  ndiOutputState: ndiOutputRecord(() => false),

  mutate: (action) => {
    const run = async () => {
      try {
        return commitMutation({ kind: 'snapshot', snapshot: await action() }, null, set);
      } catch (error) {
        console.error('[AppStore] Mutation failed:', error);
        set({ statusText: 'Operation failed' });
        throw error;
      }
    };
    return enqueueStoreWork(run);
  },

  mutatePatch: (action) => {
    const run = async (): Promise<AppSnapshot> => {
      try {
        return commitMutation({ kind: 'patch', patch: await action() }, null, set);
      } catch (error) {
        console.error('[AppStore] Patch mutation failed:', error);
        set({ statusText: 'Operation failed' });
        throw error;
      }
    };
    return enqueueStoreWork(run);
  },

  mutateWithResult: (action, batchId) => enqueueStoreWork(async () => {
    if (!snapshotMirror) throw new Error('Project snapshot is not loaded');
    const { result, change } = await action(snapshotMirror);
    if (change) commitMutation(change, batchId, set);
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
      set({ snapshot: next });
      return next;
    });
  },

  undo: () => stepHistory('undo', set),

  redo: () => stepHistory('redo', set),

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
    try {
      const loaded = await Promise.race<AppSnapshot>([
        castApi.getSnapshot(),
        inactivity,
      ]);
      await enqueueStoreWork(async () => {
        // A remount can start a second load before the first returns. Only
        // the current load may consume patches deferred during startup.
        if (snapshotInactivityWatchdog !== watchdog) return;
        snapshotMirror = loaded;
        await flushDeferredLocalPatches(set);
        set({ snapshot: snapshotMirror, statusText: 'Ready', statusTextSource: 'default' });
      });
    } catch (error) {
      if (snapshotInactivityWatchdog !== watchdog) return;
      const message = error instanceof Error ? error.message : String(error);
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
      set({ ndiOutputState: next });
    } catch (error) {
      console.error('[AppStore] Failed to update output state:', error);
      set({ statusText: `Failed to toggle ${name} output` });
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
