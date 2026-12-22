import {
  decodeAppSnapshotShape,
  isRecord,
  isSnapshotPatch,
  SNAPSHOT_TABLE_KEYS,
  type AgentChangeSummary,
  type AppSnapshot,
  type BundleImportResult,
  type MainActionId,
  type SnapshotPatch,
} from '@lumacast/protocol';
import type { AppStoreState } from '../../contexts/app-store';
import { changeRows } from './change-rows';

/** The affected ids are for the agent's follow-up actions, the rows for the person reading the chat. */
function summarizePatch(before: AppSnapshot, patch: SnapshotPatch): AgentChangeSummary {
  const changed: AgentChangeSummary['changed'] = {};
  for (const [table, rows] of Object.entries(patch.upserts)) {
    if (rows?.length) changed[table] = { upserted: rows.map((row) => row.id), deleted: [] };
  }
  for (const [table, ids] of Object.entries(patch.deletes)) {
    if (ids?.length) changed[table] = { upserted: changed[table]?.upserted ?? [], deleted: [...ids] };
  }
  const rows = changeRows(before, patch);
  return { ok: true, changed, ...(rows.length > 0 ? { rows } : {}) };
}

function countRows(snapshot: AppSnapshot): Record<string, number> {
  return Object.fromEntries(SNAPSHOT_TABLE_KEYS.map((key) => [key, snapshot[key]?.length ?? 0]));
}

/**
 * Invoke main and publish its result in the same queue slot. The callback
 * resolves asset references against the snapshot at the head of that queue.
 */
export function runAgentMutation(
  cast: Pick<AppStoreState, 'mutateWithResult'>,
  actionId: MainActionId,
  batchId: string | null,
  invoke: (snapshot: AppSnapshot) => Promise<unknown>,
): Promise<unknown> {
  return cast.mutateWithResult<unknown>(async (current) => {
    const result = await invoke(current);
    if (result == null) return { result: null };

    // The full project, media grants, file paths and local recovery path stay in Cast.
    if (actionId === 'project.importBundle') {
      const { snapshot, patch, pending } = result as BundleImportResult;
      if (!isSnapshotPatch(patch)) throw new Error('The import did not say what it changed.');
      return {
        result: {
          ok: true, counts: countRows(snapshot),
          pending: pending.map(({ kind, name, usedIn, cueIds, mediaAssetId }) => ({ kind, name, usedIn, cueIds, mediaAssetId })),
        },
        change: { kind: 'patch', patch },
      };
    }
    if (actionId === 'project.restoreBackup') {
      const snapshot = decodeAppSnapshotShape(isRecord(result) ? result.snapshot : result, {
        boundary: 'agent', operation: actionId, path: 'snapshot',
      });
      return { result: { ok: true, counts: countRows(snapshot) }, change: { kind: 'recovery', snapshot } };
    }

    if (isRecord(result) && typeof result.itemId === 'string' && isSnapshotPatch(result.patch)) {
      return {
        result: { ...summarizePatch(current, result.patch), itemId: result.itemId },
        change: { kind: 'patch', patch: result.patch },
      };
    }
    if (isSnapshotPatch(result)) {
      return { result: summarizePatch(current, result), change: { kind: 'patch', patch: result } };
    }
    // Non-project actions such as clipboard writes leave undo history alone.
    return { result };
  }, batchId);
}
