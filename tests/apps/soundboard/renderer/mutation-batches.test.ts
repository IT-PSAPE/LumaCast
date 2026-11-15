import { describe, expect, it } from 'vitest';
import { SOUND_MUTATION_BATCH_SIZE } from '../../../../apps/soundboard/shared/desktop-api';
import { runSequentialBatches } from '../../../../apps/soundboard/renderer/mutation-batches';

describe('soundboard renderer mutation batches', () => {
  it('removes 201 selected sounds as 200 plus one and undoes only those entries', async () => {
    const selectedIds = Array.from({ length: SOUND_MUTATION_BATCH_SIZE + 1 }, (_, index) => `sound-${index + 1}`);
    const history = ['older-removal'];
    const removalCalls: string[][] = [];
    const removedCount = await runSequentialBatches(selectedIds.length, SOUND_MUTATION_BATCH_SIZE, async (offset, count) => {
      const batch = selectedIds.slice(offset, offset + count);
      removalCalls.push(batch);
      history.push(...batch);
      return true;
    });

    expect(removedCount).toBe(201);
    expect(removalCalls.map((batch) => batch.length)).toEqual([200, 1]);
    expect(removalCalls.flat()).toEqual(selectedIds);

    const undoCalls: number[] = [];
    const restoredIds: string[] = [];
    const restoredCount = await runSequentialBatches(removedCount, SOUND_MUTATION_BATCH_SIZE, async (_offset, count) => {
      undoCalls.push(count);
      if (count === 1) restoredIds.push(history.pop()!);
      else restoredIds.push(...history.splice(-count, count));
      return true;
    });

    expect(restoredCount).toBe(201);
    expect(undoCalls).toEqual([200, 1]);
    expect(new Set(restoredIds)).toEqual(new Set(selectedIds));
    expect(history).toEqual(['older-removal']);
  });

  it('reports only committed items and stops before a third batch after failure', async () => {
    const calls: Array<{ offset: number; count: number }> = [];
    const completed = await runSequentialBatches(501, SOUND_MUTATION_BATCH_SIZE, async (offset, count) => {
      calls.push({ offset, count });
      return calls.length === 1;
    });

    expect(completed).toBe(200);
    expect(calls).toEqual([{ offset: 0, count: 200 }, { offset: 200, count: 200 }]);
  });
});
