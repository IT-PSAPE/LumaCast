import { expect, it, vi } from 'vitest';
import { commitSelectedReorder, moveSelectedIds, resolveActionIds, resolveSelection, runSelectionActions } from '@lumacast/selection';

it('keeps hidden selections in a range action and resumes after the first failure', async () => {
  const visible = ['a', 'b', 'c'];
  const selectable = [...visible, 'hidden'];
  const selected = resolveSelection(visible, ['a', 'hidden'], 'a', 'c', { shiftKey: true }, selectable);
  const targets = resolveActionIds(visible, selected.selectedIds, 'b', selectable);
  const action = vi.fn(async (id: string) => { if (id === 'b') throw new Error('busy'); });
  const result = await runSelectionActions(targets, action);
  expect(action.mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
  expect(result).toMatchObject({ ok: false, failedId: 'b', remainingIds: ['b', 'c', 'hidden'] });
  if (result.ok) throw new Error('Expected failure');
  const retried: string[] = [];
  expect(await runSelectionActions(result.remainingIds, (id) => { retried.push(id); })).toEqual({ ok: true });
  expect(retried).toEqual(['b', 'c', 'hidden']);
});

it('persists a grouped move through single-row reorder operations', async () => {
  const previousIds = ['a', 'b', 'c', 'd', 'e'];
  const orderedIds = moveSelectedIds(previousIds, 'b', 4, new Set(['b', 'd']));
  const stored = [...previousIds];
  await commitSelectedReorder({ fromIndex: 1, toIndex: 4, previousIds, orderedIds, movedIds: ['b', 'd'] }, (id, index) => {
    stored.splice(stored.indexOf(id), 1);
    stored.splice(index, 0, id);
  });
  expect(orderedIds).toEqual(['a', 'c', 'e', 'b', 'd']);
  expect(stored).toEqual(orderedIds);
});
