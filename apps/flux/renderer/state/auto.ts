// What the engine works out: one setting for the chosen photos, or everything for a whole shoot.
import { cropShapes, shownCrop, type AutoSettings, type Photo, type Recipe } from '@lumacast/photo-model';
import { plural } from '../../shared/text';
import { withAspect } from '../stage/crop-frame';
import type { State } from './store';
import { activeRatio, shownRecipe } from './view';
import type { Change, Work } from './work';

/** Photos the engine is asked about at the same time. */
const AT_ONCE = 4;

export function createAuto({ store, api, notify, fail, refresh, inTurn, edit }: Work & { edit: (change: Change, ids?: readonly string[]) => Promise<void> }) {
  const { get, set } = store;

  /** Asks about each photo, then makes one change of the answers. Says whether there were any, or null when every photo failed. */
  async function suggest(kind: NonNullable<State['asking']>, title: string, ask: (photo: Photo, recipe: Recipe) => Promise<Partial<Recipe> | null>, ids: readonly string[] = get().selected) {
    set({ asking: kind });
    const found = new Map<string, Partial<Recipe> | null>(), failures: unknown[] = [], waiting = [...ids];
    async function askNext() {
      for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
        const photo = get().photos.get(id);
        try { if (photo) found.set(id, await ask(photo, shownRecipe(get(), photo))); } catch (error) { failures.push(error); }
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, askNext));
    set({ asking: null });
    // One photo that cannot be read does not cost the others their answer.
    if (failures.length) fail(ids.length > 1 ? `${title} of ${plural(failures.length)}` : title)(failures[0]);
    await edit((photo) => found.get(photo.id) ?? null, ids);
    return found.size ? [...found.values()].some(Boolean) : null;
  }
  const autoLight = () => suggest('light', 'Could not set the light', (photo, recipe) => api.command('suggest_light', { id: photo.id, recipe }));
  async function autoBalance() {
    let sure = false;
    const answered = await suggest('color', 'Could not set the color', async (photo, recipe) => {
      const found = await api.command('suggest_white_balance', { id: photo.id, recipe });
      // Nothing to correct also means nothing white was found to go by.
      if (found.temperature || found.tint) sure = true;
      return found.temperature || found.tint ? found : null;
    });
    if (!sure && answered !== null) notify({ title: 'No clear white found, use the picker' });
  }
  async function pickBalance(at: [number, number]) {
    const { active } = get();
    set({ picking: false });
    if (active) await suggest('color', 'Could not set the color', (photo, recipe) => api.command('suggest_white_balance', { id: photo.id, recipe, at }), [active]);
  }
  async function autoStraighten() {
    const found = await suggest('straighten', 'Could not find the tilt', (photo, recipe) => api.command('suggest_straighten', { id: photo.id, recipe }));
    if (found === false) notify({ title: 'No clear line found' });
  }
  /** Frames them in the ratio the open photo has. */
  async function framePeople() {
    const now = activeRatio(get());
    if (!now) return;
    let framed = false;
    const found = await suggest('people', 'Could not find the crop', async (photo, recipe) => {
      const known = cropShapes.find(([, , value]) => value !== null && Math.abs(value - now.aspect) < 0.001), itsOwn = now.row === 'original';
      const answer = await api.command('suggest_crop', { id: photo.id, recipe, shape: (!itsOwn && known?.[0]) || 'original' });
      if (!answer) return null;
      const crop = itsOwn || known ? answer.crop : withAspect(answer.crop, now.aspect, photo, recipe), before = shownCrop(photo, recipe);
      if ((['x', 'y', 'width', 'height'] as const).some((side) => Math.abs(crop[side] - before[side]) > 0.001)) return { crop };
      framed = true;
      return null;
    });
    if (found === false) notify({ title: framed ? 'Already framed' : 'No clear people found' });
  }

  // A whole shoot

  async function runAuto(settings: AutoSettings, ids: readonly string[], redo: boolean) {
    set({ autoOpen: false });
    await inTurn(() => api.command('start_auto', { ids: [...ids], settings, redo }).then(refresh)).catch(fail('Auto could not start'));
  }
  const saveAuto = (id: string, auto: AutoSettings) => void api.command('set_shoot_auto', { id, auto }).then(refresh).catch(fail('Could not save'));
  const cancelAuto = () => void api.command('cancel_auto').then(refresh).catch(fail('Could not stop Auto'));

  return { autoLight, autoBalance, pickBalance, autoStraighten, framePeople, runAuto, saveAuto, cancelAuto };
}
