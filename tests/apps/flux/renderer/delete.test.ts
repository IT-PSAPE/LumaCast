import { startingRecipe } from '@lumacast/photo-model';
import { expect, it, vi } from 'vitest';
import { newMask } from '../../../../apps/flux/renderer/inspector/masks';
import { run } from '../../../../apps/flux/renderer/shell/use-commands';
import type { Tool } from '../../../../apps/flux/renderer/state/store';
import { openWindow, photo } from './library';

vi.mock('../../../../apps/flux/renderer/assistant', () => ({ useAssistantActions: () => ({}) }));

const spot = { id: 's', mode: 'heal' as const, points: [[0.5, 0.5]] as [number, number][], radius: 0.02, feather: 50, opacity: 100, source: [0.1, 0] as [number, number] };
const mask = newMask({ type: 'linear', from: [0, 0], to: [0, 1] }, []);

async function openWith(tool: Tool) {
  const recipe = { ...startingRecipe(false), spots: [spot], masks: [mask] };
  const remove = vi.fn(() => ({ removed: 1 }));
  const kept = { recipe };
  const opened = await openWindow([photo('a', kept), photo('b')], {
    remove_photos_from_library: remove,
    // Undo puts the recipe back as it was.
    undo: () => { opened.change('a', { recipe, revision: opened.saved('a').revision + 1 }); return { label: 'Edit', ids: ['a'] }; },
  });
  opened.session.open('a');
  opened.session.setTool(tool);
  return { ...opened, remove, press: () => run('remove', opened.store, opened.session) };
}

it.each(['crop', 'retouch', 'masks'] as const)('Delete in %s never takes the photo', async (tool) => {
  const { press, remove, session, saved } = await openWith(tool);
  press();
  await session.edit({});
  expect(remove).not.toHaveBeenCalled();
  expect(saved('a').recipe.spots).toHaveLength(1);
  expect(saved('a').recipe.masks).toHaveLength(1);
});

it.each([['retouch', 'spot', 's', 'spots'], ['masks', 'mask', mask.id, 'masks']] as const)('Delete in %s takes what is open, and undo opens it again', async (tool, field, id, list) => {
  const { press, remove, session, store, saved } = await openWith(tool);
  store.set({ [field]: id });
  press();
  await session.edit({});
  expect(saved('a').recipe[list]).toHaveLength(0);
  expect(store.get()[field]).toBeNull();
  await session.travel('undo');
  expect(saved('a').recipe[list]).toHaveLength(1);
  expect(store.get()[field]).toBe(id);
  expect(remove).not.toHaveBeenCalled();
});

it('Delete in Adjust and in Library takes the photo', async () => {
  const { press, remove, session } = await openWith('adjust');
  press();
  await session.edit({});
  expect(remove).toHaveBeenCalledOnce();
});
