import { expect, it } from 'vitest';
import { openWindow, photo } from './library';

/** An answer that comes when the test says so. */
function later<T>() {
  let give!: (value: T) => void;
  const answer = new Promise<T>((resolve) => { give = resolve; });
  return { answer, give };
}
const reset = ({ photos }: { photos: { id: string }[] }) => photos.map(({ id }) => id);

it('resets the photo that was open, also when another one is opened before its turn', async () => {
  const slow = later<void>();
  const { session, sent, saved, change } = await openWindow([photo('a'), photo('b')], {
    apply_batch_edits: async () => { await slow.answer; change('a', { revision: 1, recipe: { ...saved('a').recipe, exposure: 1 } }); },
    reset_edits: reset,
  });
  void session.edit({ exposure: 1 });
  const done = session.reset();
  session.select('b');
  slow.give();
  await done;
  // With the revision it has by then, not the one it had at the click.
  expect(sent('reset_edits')).toEqual([{ photos: [{ id: 'a', expectedRevision: 1 }] }]);
});

it('keeps a mark behind the change made before it', async () => {
  const slow = later<void>();
  const { session, command } = await openWindow([photo('a')], { apply_batch_edits: () => slow.answer });
  void session.edit({ exposure: 1 });
  const done = session.mark({ rating: 3 });
  slow.give();
  await done;
  expect(command.mock.calls.map(([name]) => name).filter((name) => name !== 'get_app_delta')).toEqual(['apply_batch_edits', 'update_photos_metadata']);
});

it('brings back from a message just what the message is about, also after other changes', async () => {
  const { session, notices, history, sent } = await openWindow([photo('a'), photo('b')], {
    remove_photos_from_library: () => { Object.assign(history, { undo: 'Remove', step: 'removal' }); },
    restore_photos_to_library: ({ ids }: { ids: string[] }) => ids,
    undo: ({ step }: { step?: string }) => (step === history.step ? { ids: [], label: 'Remove' } : null),
  });
  await session.remove(['b']);
  const action = notices[0]!.action!;
  Object.assign(history, { undo: 'Remove', step: 'another removal' });
  action.onClick();
  await expect.poll(() => sent('restore_photos_to_library')).toEqual([{ ids: ['b'] }]);
  expect(sent('undo')).toEqual([{ step: 'removal' }]);
  Object.assign(history, { step: 'removal' });
  action.onClick();
  await expect.poll(() => sent('undo')).toHaveLength(2);
  expect(sent('restore_photos_to_library')).toHaveLength(1);
});

it('asks about a few photos at a time, and keeps the answers when one cannot be read', async () => {
  let now = 0, most = 0;
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const { session, store, saved, notices, sent } = await openWindow(ids.map((id) => photo(id)), {
    suggest_white_balance: async ({ id }: { id: string }) => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 1));
      now--;
      if (id === 'c') throw new Error('DECODE_FAILED: c.jpg');
      return { temperature: 9, tint: 0 };
    },
  });
  store.set({ selected: ids });
  await session.autoBalance();
  expect(most).toBe(4);
  expect(sent('apply_batch_edits')).toHaveLength(1);
  expect(ids.filter((id) => saved(id).recipe.temperature === 9)).toEqual(ids.filter((id) => id !== 'c'));
  expect(notices.map(({ title }) => title)).toEqual(['Could not set the color of 1 photo']);
  expect(store.get().asking).toBeNull();
});

it('makes one step of a held key, and another of the next press', async () => {
  const { session, sent } = await openWindow([photo('a')]);
  session.holdKey(true);
  await session.edit({ exposure: 0.1 });
  await session.edit({ exposure: 0.2 });
  session.holdKey(false);
  session.holdKey(true);
  await session.edit({ exposure: 0.3 });
  session.holdKey(false);
  await session.edit({ exposure: 0.4 });
  const [first, second, third, last] = (sent('apply_batch_edits') as { editSessionId?: string }[]).map(({ editSessionId }) => editSessionId);
  expect(first).toBeTruthy();
  expect(second).toBe(first);
  expect(third).not.toBe(first);
  expect(last).toBeUndefined();
});

it('frames people, and says why when nothing changes', async () => {
  let answer: unknown = null;
  const { session, saved, sent, notices } = await openWindow([photo('a')], { suggest_crop: () => answer });
  await session.framePeople({ id: '1:1', swap: false });
  expect(sent('apply_batch_edits')).toEqual([]);
  expect(notices.map(({ title }) => title)).toEqual(['No clear people found']);
  const crop = { x: 0.1, y: 0.1, width: 0.4, height: 0.6 };
  answer = { crop, everyone: true };
  await session.framePeople({ id: '1:1', swap: false });
  expect(saved('a').recipe.crop).toMatchObject(crop);
  expect(notices).toHaveLength(1);
  await session.framePeople({ id: '1:1', swap: false });
  expect(sent('apply_batch_edits')).toHaveLength(1);
  expect(notices[1]!.title).toBe('Already framed');
});
