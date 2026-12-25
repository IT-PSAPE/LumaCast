// Renaming shoots, and taking photos out of the library.
import { plural } from '../../shared/text';
import type { Work } from './work';

export function createShoots({ store, api, notify, fail, refresh, inTurn, travel }: Work & { travel: (way: 'undo', step: string) => Promise<boolean> }) {
  const { get } = store;

  /** Says what is gone. Its Undo brings back just that, also when other changes came after it. */
  function removed(title: string, ids: readonly string[]) {
    const { step } = get().history;
    async function back() {
      if (step && await travel('undo', step)) return;
      if (ids.length) await restore(ids);
      else notify({ title: 'There are newer changes', description: 'Undo those first.' });
    }
    notify({ title, action: { label: 'Undo', onClick: () => void back() } });
  }
  const renameShoot = (id: string, name: string) => void api.command('rename_shoot', { id, name }).then(refresh).catch(fail('Could not rename'));
  async function removeShoot(id: string) {
    const name = get().shoots.find((shoot) => shoot.id === id)?.name ?? 'Shoot', ids = [...get().photos.values()].filter(({ shootId }) => shootId === id).map((photo) => photo.id);
    await inTurn(() => api.command('remove_shoot', { id }).then(refresh)).then(() => removed(`${name} removed`, ids)).catch(fail('Could not remove'));
  }
  async function remove(ids: readonly string[] = get().selected) {
    if (!ids.length) return;
    await inTurn(() => api.command('remove_photos_from_library', { ids: [...ids] }).then(refresh))
      .then(() => removed(`${plural(ids.length)} removed`, ids)).catch(fail('Could not remove'));
  }
  const restore = (ids: readonly string[]) => inTurn(() => api.command('restore_photos_to_library', { ids: [...ids] }).then(refresh)).catch(fail('Could not bring them back'));

  return { renameShoot, removeShoot, remove, restore };
}
