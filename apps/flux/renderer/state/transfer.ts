// Photos that come in and go out.
import type { ExportOptions } from '@lumacast/photo-model';
import type { ImportAnswer } from '../../shared/photo-command';
import { lastPathPart, plural } from '../../shared/text';
import { cardNote, type CardSource } from './card';
import { exportProblem } from './problem';
import type { State } from './store';
import type { Work } from './work';

export function createTransfer({ store, api, notify, fail, refresh, inTurn, openShoot }: Work & { openShoot: (id: string) => void }) {
  const { get, set } = store;

  /** `stay` leaves the open shoot open, unless the photos make a new one. */
  async function bringIn(ask: () => Promise<ImportAnswer>, stay: boolean) {
    const known = new Set(get().shoots.map(({ id }) => id));
    set({ importing: true, cardNote: null });
    let opened = false;
    // The new shoot opens as soon as it is there, so culling can start while photos arrive.
    const stop = store.subscribe(() => {
      const fresh = opened ? undefined : get().shoots.find(({ id }) => !known.has(id));
      if (fresh) { opened = true; openShoot(fresh.id); }
    });
    try {
      const result = await ask();
      await refresh();
      const target = result.shootId ?? get().photos.get(result.already[0] ?? '')?.shootId;
      if (!stay && target && target !== get().shoot && (!opened || !result.imported.length)) openShoot(target);
      const note = cardNote(result);
      set({ cardNote: note });
      if (result.unfinished) notify({ title: 'Import stopped', description: result.diskFull ? 'The disk is full.' : 'The photos can’t be reached.', tone: 'warning' });
      else if (result.errors.length) notify({ title: `${plural(result.errors.length, 'file')} could not be read`, description: lastPathPart(result.errors[0]!.path) ?? undefined, tone: 'warning' });
      else if (result.joined && result.imported.length) notify({ title: `${plural(result.imported.length)} added to ${result.joined}`, tone: 'success' });
      else if (note) return;
      else if (!result.imported.length && !result.found.length) notify({ title: result.already.length ? 'These photos are already here' : 'No photos found' });
      else if (result.already.length) notify({ title: `${plural(result.already.length)} already here` });
    } catch (error) { fail('Could not import')(error); } finally {
      stop();
      set({ importing: false });
    }
  }
  /** Photos on a disk stay where they are. The ones on a memory card are copied, and that asks first. */
  async function importPaths(paths: readonly string[], shootId?: string) {
    if (!paths.length) return;
    set({ importing: true });
    try {
      const { card, photos, copyFolder } = await api.command('look_at_import', { paths: [...paths] });
      if (card && photos) {
        set({ importing: false, dialog: 'card', card: { paths, shootId, photos, folder: copyFolder } });
        return;
      }
    } catch (error) {
      set({ importing: false });
      fail('Could not import')(error);
      return;
    }
    await start(paths, shootId);
  }
  const start = (paths: readonly string[], shootId?: string) => bringIn(() => api.command('import_photos', { paths: [...paths], ...(shootId ? { shootId } : {}) }), false);
  /** Fails when the folder cannot be used, and the dialog stays. */
  async function importCard({ paths, shootId, folder: before }: CardSource, folder: string) {
    if (folder !== before) await api.command('set_copy_folder', { directory: folder });
    set({ dialog: null });
    await start(paths, shootId);
  }
  const continueImport = (id: string) => void bringIn(() => api.command('continue_import', { id }), true);
  const forgetImport = (id: string) => void api.command('forget_import', { id }).then(refresh).catch(fail('Could not save this change'));
  async function chooseImport(folder: boolean, shootId?: string) {
    if (!get().importing) await api.chooseImport(folder).then((paths) => importPaths(paths, shootId)).catch(fail('Could not import'));
  }
  const closeCardNote = () => set({ cardNote: null });
  const cancelImport = () => void api.command('cancel_import').catch(fail('Could not stop the import'));

  async function exportPhotos(options: Omit<ExportOptions, 'ids'>, ids: readonly string[]) {
    await inTurn(() => api.command('export_photos', { ...options, ids: [...ids] }).then(refresh));
  }
  const cancelExport = (id: string) => void api.command('cancel_export_job', { id }).then(refresh).catch(fail('Could not stop the export'));

  const announced = new Set<string>();
  function announceExports(before: State, after: State) {
    for (const job of after.jobs) {
      const old = before.jobs.find(({ id }) => id === job.id);
      if (!old || announced.has(job.id) || job.status === 'queued' || job.status === 'running') continue;
      if (old.status !== 'queued' && old.status !== 'running') continue;
      announced.add(job.id);
      const show = { label: 'Show', onClick: () => void api.revealExport(job.id).catch(fail('Could not open the folder')) };
      if (job.errors.length) notify({ title: `${plural(job.errors.length)} could not be exported`, description: exportProblem(job), tone: 'error', ...(job.outputs.length ? { action: show } : {}) });
      else if (job.outputs.length) notify({ title: `${plural(job.outputs.length)} exported`, tone: 'success', action: show });
    }
  }

  return { importPaths, importCard, continueImport, forgetImport, chooseImport, cancelImport, closeCardNote, exportPhotos, cancelExport, announceExports };
}
