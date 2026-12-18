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

/** Only the affected ids are needed by an agent's follow-up actions. */
function summarizePatch(patch: SnapshotPatch): AgentChangeSummary {
  const changed: AgentChangeSummary['changed'] = {};
  for (const [table, rows] of Object.entries(patch.upserts)) {
    if (rows?.length) changed[table] = { upserted: rows.map((row) => row.id), deleted: [] };
  }
  for (const [table, ids] of Object.entries(patch.deletes)) {
    if (ids?.length) changed[table] = { upserted: changed[table]?.upserted ?? [], deleted: [...ids] };
  }
  return { ok: true, changed };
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
        result: { ...summarizePatch(result.patch), itemId: result.itemId },
        change: { kind: 'patch', patch: result.patch },
      };
    }
    if (isSnapshotPatch(result)) {
      return { result: summarizePatch(result), change: { kind: 'patch', patch: result } };
    }
    // Non-project actions such as clipboard writes leave undo history alone.
    return { result };
  }, batchId);
}
