// Photos that come in and go out.
import type { ExportJob, ExportOptions } from '@lumacast/photo-model';
import type { ImportAnswer } from '../../shared/photo-command';
import { lastPathPart, plural } from '../../shared/text';
import { cardNote, type CardSource } from './card';
import { awayProblem, exportProblem, folderProblem } from './problem';
import type { State } from './store';
import type { Notice, Work } from './work';

export function createTransfer({ store, api, notify, dismiss, fail, refresh, inTurn, openShoot }: Work & { openShoot: (id: string) => void }) {
  const { get, set } = store;

  /** What an import came to. The next one makes it old, so they take each other's place. */
  const report = (notice: Notice) => notify({ ...notice, id: 'import' });

  /** `card` puts away what was said of the last one. `stay` leaves the open shoot open, unless the photos make a new one. */
  async function bringIn(ask: () => Promise<ImportAnswer>, { card, stay = false }: { card: boolean; stay?: boolean }, failed: (error: unknown) => void = fail('Could not import')) {
    const known = new Set(get().shoots.map(({ id }) => id));
    dismiss('import');
    set({ importing: true, ...(card ? { cardNote: null } : {}) });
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
      if (note) set({ cardNote: note });
      if (result.unfinished) report({ title: 'Import stopped', description: result.diskFull ? 'The disk is full.' : 'The photos can’t be reached.', tone: 'warning' });
      else if (result.errors.length) report({ title: `${plural(result.errors.length, 'file')} could not be read`, description: lastPathPart(result.errors[0]!.path) ?? undefined, tone: 'warning' });
      else if (result.joined && result.imported.length) report({ title: `${plural(result.imported.length)} added to ${result.joined}`, tone: 'success' });
      else if (note) return;
      else if (!result.imported.length && !result.found.length) report({ title: result.already.length ? 'These photos are already here' : 'No photos found' });
      else if (result.already.length) report({ title: `${plural(result.already.length)} already here` });
    } catch (error) { failed(error); } finally {
      stop();
      set({ importing: false });
    }
  }
  /** Photos on a disk stay where they are. The ones on a memory card are copied, and that asks first. */
  async function importPaths(paths: readonly string[], shootId?: string) {
    if (!paths.length) return;
    set({ importing: true });
    let card: boolean;
    try {
      const look = await api.command('look_at_import', { paths: [...paths] }), { photos, copyFolder } = look;
      card = look.card;
      if (card && photos) {
        set({ importing: false, dialog: 'card', card: { paths, shootId, photos, folder: copyFolder } });
        return;
      }
    } catch (error) {
      set({ importing: false });
      fail('Could not import')(error);
      return;
    }
    await start(paths, shootId, card);
  }
  const start = (paths: readonly string[], shootId: string | undefined, card: boolean, failed?: (error: unknown) => void) => bringIn(() => api.command('import_photos', { paths: [...paths], ...(shootId ? { shootId } : {}) }), { card }, failed);
  /** Fails when the folder cannot be used, and the dialog stays. */
  async function importCard(card: CardSource, folder: string) {
    const { paths, shootId } = card;
    // Also for the folder it had: this makes it, and finds out whether it can be written to.
    await api.command('set_copy_folder', { directory: folder });
    set({ dialog: null });
    await start(paths, shootId, true, (error) => {
      // Whether the folder is on the card itself only shows now, so the question comes back.
      if (String(error).includes('COPY_FOLDER') && !get().dialog) set({ dialog: 'card', card: { ...card, folder, problem: folderProblem(error) } });
      else fail('Could not import')(error);
    });
  }
  const continueImport = (id: string) => void bringIn(() => api.command('continue_import', { id }), { card: !!get().imports.find((one) => one.id === id)?.copying, stay: true });
  function forgetImport(id: string) {
    dismiss('import');
    void api.command('forget_import', { id }).then(refresh).catch(fail('Could not save this change'));
  }
  async function chooseImport(folder: boolean, shootId?: string) {
    if (!get().importing) await api.chooseImport(folder).then((paths) => importPaths(paths, shootId)).catch(fail('Could not import'));
  }
  const closeCardNote = () => set({ cardNote: null });
  const cancelImport = () => void api.command('cancel_import').catch(fail('Could not stop the import'));

  async function exportPhotos(options: Omit<ExportOptions, 'ids'>, ids: readonly string[]) {
    await inTurn(() => api.command('export_photos', { ...options, ids: [...ids] }).then(begun));
  }
  /** Tries what an export left out once more. When the folder is still away, the offer stays. */
  const retryExport = (id: string) => inTurn(async () => {
    // Pressed twice, it was done the first time.
    if (get().jobs.some((job) => job.id === id && job.canRetry)) await api.command('retry_export', { id }).then(begun);
  }).catch((error: unknown) => notify({ title: 'Could not export', description: awayProblem(error), tone: 'error' }));
  const putExportAway = (id: string) => set(({ exportsPutAway }) => ({ exportsPutAway: [...exportsPutAway, id] }));
  const cancelExport = (id: string) => void api.command('cancel_export_job', { id }).then(refresh).catch(fail('Could not stop the export'));

  const announced = new Set<string>();
  /** Started here. A small one can be over before the window reads of it. */
  const own = new Set<string>();
  function begun({ id }: ExportJob) {
    own.add(id);
    return refresh();
  }
  function announceExports(before: State, after: State) {
    for (const job of after.jobs) {
      const old = before.jobs.find(({ id }) => id === job.id);
      if (announced.has(job.id) || job.status === 'queued' || job.status === 'running') continue;
      if (!own.has(job.id) && old?.status !== 'queued' && old?.status !== 'running') continue;
      announced.add(job.id);
      const show = { label: 'Show', onClick: () => void api.revealExport(job.id).catch(fail('Could not open the folder')) };
      if (job.errors.length) notify({ title: `${plural(job.errors.length)} could not be exported`, description: exportProblem(job), tone: 'error', ...(job.outputs.length ? { action: show } : {}) });
      else if (job.outputs.length) notify({ title: `${plural(job.outputs.length)} exported`, tone: 'success', action: show });
    }
  }

  return { importPaths, importCard, continueImport, forgetImport, chooseImport, cancelImport, closeCardNote, exportPhotos, retryExport, putExportAway, cancelExport, announceExports };
}
