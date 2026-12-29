import { useSyncExternalStore } from 'react';
import type { Id } from '@lumacast/kernel';
import type { Cue } from '@lumacast/automation';
import type { MediaAsset } from '@lumacast/composition';
import type {
  BundleConflictAction,
  BundleImportConnectionChoice,
  BundleInspection,
  BundlePendingConnection,
} from '@lumacast/protocol';
import { useCast } from '../../contexts/app-context';
import { holdProject, tellEditDropped, useAppStore } from '../../contexts/app-store';
import { castApi } from '@renderer/runtime/cast-gateway';
import { readableError } from '@renderer/runtime/readable-error';

/** The dialog that shows only when an import hits a snag: things that already exist, or things to connect. */
export interface ImportReview {
  filePath: string;
  fileName: string;
  inspection: BundleInspection;
  decisions: Readonly<Record<string, BundleConflictAction>>;
  /** Connections made in the dialog, by connection key. `label` is what the row shows once chosen. */
  choices: Readonly<Record<string, BundleImportConnectionChoice & { label: string }>>;
}

/**
 * A pending connection as the renderer keeps it. Media sources reach the
 * renderer masked, so the library row's source is noted as this renderer saw
 * it right after the import: once it changes, the file has been chosen.
 */
export interface ImportedConnection extends BundlePendingConnection {
  assetSrcAtImport?: string;
  /**
   * Set once a file is chosen for it from the list. The library is
   * content-addressed, so choosing the very same file elsewhere leaves the
   * row's source as it was.
   */
  made?: boolean;
}

export interface BundleImportState {
  review: ImportReview | null;
  busy: boolean;
  /** The last import, and what it left to connect. Kept for the session, so Settings can list it. */
  lastImport: { fileName: string; pending: readonly ImportedConnection[] } | null;
  error: string | null;
}

let state: BundleImportState = { review: null, busy: false, lastImport: null, error: null };
const listeners = new Set<() => void>();

function setState(next: Partial<BundleImportState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

// The choices were made against what the last project had in it.
useAppStore.subscribe((app, before) => {
  if (app.project === before.project) return;
  if (state.review) tellEditDropped();
  setState({ review: null, lastImport: null, error: null });
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** For tests: forget the last import and close the dialog. */
/** Marks one of the last import's connections as made. */
export function markConnectionMade(key: string) {
  const { lastImport } = state;
  if (!lastImport) return;
  setState({ lastImport: { ...lastImport, pending: lastImport.pending.map((connection) => (connection.key === key ? { ...connection, made: true } : connection)) } });
}

/** Why the last import did not happen, unless its dialog is open and says so. */
export function importFailure(): string | null {
  return state.review ? null : state.error;
}

export function resetBundleImportState() {
  state = { review: null, busy: false, lastImport: null, error: null };
  for (const listener of listeners) listener();
}

export function bundleFileName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

export function isBundlePath(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.cst');
}

/** "Welcome", "Welcome and Message", "Welcome, Message and Close". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function cueTargetId(cue: Cue): Id | null {
  const payload = cue.payload as Record<string, unknown>;
  for (const key of ['overlayId', 'stageId', 'target'] as const) {
    if (typeof payload[key] === 'string') return payload[key] as Id;
  }
  return null;
}

/** Whether a pending connection has been made since the import, read from the project as it is now. */
export function isConnectionMade(
  pending: ImportedConnection,
  project: { cues: readonly Cue[]; overlays: ReadonlyArray<{ id: Id }>; stages: ReadonlyArray<{ id: Id }>; automations: ReadonlyArray<{ id: Id }>; mediaAssets: readonly MediaAsset[] },
): boolean {
  if (pending.made) return true;
  if (pending.kind === 'media') {
    const asset = project.mediaAssets.find((candidate) => candidate.id === pending.mediaAssetId);
    return !asset || asset.src !== pending.assetSrcAtImport;
  }
  const targets = new Set((pending.kind === 'overlay' ? project.overlays : pending.kind === 'stage' ? project.stages : project.automations).map((target) => target.id));
  return pending.cueIds.every((cueId) => {
    const cue = project.cues.find((candidate) => candidate.id === cueId);
    if (!cue) return true;
    const target = cueTargetId(cue);
    return target !== null && targets.has(target);
  });
}

/** The cue pointed at `targetId` instead, keeping everything else about it. */
export function retargetCuePayload(cue: Cue, targetId: Id): Cue['payload'] {
  const payload = cue.payload as Record<string, unknown>;
  if ('overlayId' in payload) return { overlayId: targetId } as Cue['payload'];
  if ('stageId' in payload) return { stageId: targetId } as Cue['payload'];
  return { ...payload, target: targetId } as Cue['payload'];
}

export function useBundleImport() {
  const current = useSyncExternalStore(subscribe, () => state);
  const { mutateWithResult, setStatusText } = useCast();

  async function finalize(filePath: string, review: ImportReview | null) {
    setState({ busy: true, error: null });
    const requireProject = holdProject();
    try {
      const decisions = review ? Object.entries(review.decisions).map(([key, action]) => ({ key, action })) : [];
      const connections = review ? Object.values(review.choices).map(({ label: _label, ...choice }) => choice) : [];
      const pending = await mutateWithResult(async () => {
        const result = await castApi.finalizeImportBundle(filePath, { decisions, connections });
        const srcByAssetId = new Map(result.snapshot.mediaAssets.map((asset) => [asset.id, asset.src]));
        const imported: ImportedConnection[] = result.pending.map((connection) => (connection.mediaAssetId
          ? { ...connection, assetSrcAtImport: srcByAssetId.get(connection.mediaAssetId) ?? '' }
          : connection));
        return { result: imported, change: { kind: 'patch', patch: result.patch } };
      }, null);
      requireProject();
      const fileName = bundleFileName(filePath);
      setState({ review: null, lastImport: { fileName, pending } });
      setStatusText(`${fileName} was added.`);
    } catch (error) {
      setState({ error: readableError(error) });
    } finally {
      setState({ busy: false });
    }
  }

  /** Imports the file. Stops to ask only when something already exists here or needs connecting. */
  async function importFile(filePath: string, requireReview = false): Promise<void> {
    if (state.busy) return;
    setState({ busy: true, error: null });
    let inspection: BundleInspection;
    const requireProject = holdProject();
    try {
      inspection = await castApi.inspectImportBundle(filePath);
      requireProject();
    } catch (error) {
      setState({ busy: false, error: readableError(error) });
      return;
    }
    setState({ busy: false });
    if (!requireReview && inspection.conflicts.length === 0 && inspection.connections.length === 0) {
      await finalize(filePath, null);
      return;
    }
    // Each conflict starts on Skip.
    const decisions = Object.fromEntries(inspection.conflicts.map((conflict) => [conflict.key, 'skip' as const]));
    setState({ review: { filePath, fileName: bundleFileName(filePath), inspection, decisions, choices: {} } });
  }

  async function chooseAndImport() {
    try {
      const filePath = await castApi.chooseBundleImportPath();
      if (filePath) await importFile(filePath);
    } catch (error) {
      setState({ error: readableError(error) });
    }
  }

  async function chooseAndReview() {
    if (state.busy || state.review) return;
    try {
      const filePath = await castApi.chooseBundleImportPath();
      if (filePath) await importFile(filePath, true);
      if (state.error) setStatusText(state.error);
    } catch (error) {
      const message = readableError(error);
      setState({ error: message });
      setStatusText(message);
    }
  }

  function updateReview(change: (review: ImportReview) => ImportReview) {
    if (state.review) setState({ review: change(state.review) });
  }

  return {
    state: current,
    actions: {
      importFile,
      chooseAndImport,
      chooseAndReview,
      confirm: () => (state.review ? finalize(state.review.filePath, state.review) : Promise.resolve()),
      cancel: () => setState({ review: null }),
      setDecision: (key: string, action: BundleConflictAction) => updateReview((review) => ({ ...review, decisions: { ...review.decisions, [key]: action } })),
      setAllDecisions: (action: BundleConflictAction) => updateReview((review) => ({
        ...review,
        decisions: Object.fromEntries(Object.keys(review.decisions).map((key) => [key, action])),
      })),
      setChoice: (key: string, choice: (BundleImportConnectionChoice & { label: string }) | null) => updateReview((review) => {
        const choices = { ...review.choices };
        if (choice) choices[key] = choice;
        else delete choices[key];
        return { ...review, choices };
      }),
      dismissLastImport: () => setState({ lastImport: null }),
      clearError: () => setState({ error: null }),
    },
  };
}
