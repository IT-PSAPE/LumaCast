// Photos that come in and go out.
import type { ExportOptions } from '@lumacast/photo-model';
import type { ImportAnswer } from '../../shared/photo-command';
import { lastPathPart, plural } from '../../shared/text';
import { exportProblem } from './problem';
import type { State } from './store';
import type { Work } from './work';

export function createTransfer({ store, api, notify, fail, refresh, inTurn, openShoot }: Work & { openShoot: (id: string) => void }) {
  const { get, set } = store;

  /** `stay` leaves the open shoot open, unless the photos make a new one. */
  async function bringIn(ask: () => Promise<ImportAnswer>, stay: boolean) {
    const known = new Set(get().shoots.map(({ id }) => id));
    set({ importing: true });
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
      if (result.unfinished) notify({ title: 'Import stopped', description: 'The photos can’t be reached.', tone: 'warning' });
      else if (result.errors.length) notify({ title: `${plural(result.errors.length, 'file')} could not be read`, description: lastPathPart(result.errors[0]!.path) ?? undefined, tone: 'warning' });
      else if (!result.imported.length && !result.found.length) notify({ title: result.already.length ? 'These photos are already here' : 'No photos found' });
      else if (result.joined) notify({ title: `${plural(result.imported.length)} added to ${result.joined}`, tone: 'success' });
      else if (result.already.length) notify({ title: `${plural(result.already.length)} already here` });
    } catch (error) { fail('Could not import')(error); } finally {
      stop();
      set({ importing: false });
    }
  }
  async function importPaths(paths: readonly string[], shootId?: string) {
    if (paths.length) await bringIn(() => api.command('import_photos', { paths: [...paths], ...(shootId ? { shootId } : {}) }), false);
  }
  const continueImport = (id: string) => void bringIn(() => api.command('continue_import', { id }), true);
  const forgetImport = (id: string) => void api.command('forget_import', { id }).then(refresh).catch(fail('Could not save this change'));
  async function chooseImport(folder: boolean, shootId?: string) {
    if (!get().importing) await api.chooseImport(folder).then((paths) => importPaths(paths, shootId)).catch(fail('Could not import'));
  }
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

  return { importPaths, continueImport, forgetImport, chooseImport, cancelImport, exportPhotos, cancelExport, announceExports };
}
