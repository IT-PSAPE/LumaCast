import {
  decodeAppSnapshotShape,
  isRecord,
  isSnapshotPatch,
  SNAPSHOT_TABLE_KEYS,
  type AgentChangeSummary,
  type AppSnapshot,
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

    if (actionId === 'project.importBundle' || actionId === 'project.restoreBackup') {
      const recovery = actionId === 'project.restoreBackup';
      const snapshot = decodeAppSnapshotShape(recovery && isRecord(result) ? result.snapshot : result, {
        boundary: 'agent', operation: actionId, path: recovery ? 'snapshot' : '',
      });
      // The full project, media grants and local recovery path stay in Cast.
      const counts = Object.fromEntries(SNAPSHOT_TABLE_KEYS.map((key) => [key, snapshot[key]?.length ?? 0]));
      return { result: { ok: true, counts }, change: { kind: recovery ? 'recovery' : 'snapshot', snapshot } };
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
