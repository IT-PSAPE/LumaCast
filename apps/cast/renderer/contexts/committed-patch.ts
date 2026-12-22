import type { SnapshotPatch } from '@lumacast/protocol';
import type { HistoryOptions } from './app-store';

/**
 * Runs a write and returns what it committed. A create finds its new row here:
 * whatever else is new in the project may be another operator's.
 */
export async function commitPatch(
  mutatePatch: (action: () => Promise<SnapshotPatch>, history?: HistoryOptions) => Promise<unknown>,
  action: () => Promise<SnapshotPatch>,
  history?: HistoryOptions,
): Promise<SnapshotPatch> {
  let committed: SnapshotPatch | null = null;
  await mutatePatch(async () => (committed = await action()), history);
  if (!committed) throw new Error('The write finished without a result');
  return committed;
}
