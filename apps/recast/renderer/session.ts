import type { FileInfo, Intake, RecastApi } from '../shared/api';
import { kindFor, type Kind } from '../shared/kinds';
import { cropped } from './framing';
import {
  closeQuestion, exportingWords, folderWords, goneWords, notAddedWords, openQuestion, removeQuestion, tooManyWords, unreadableWords, type Notice, type Question, type WorkKind,
} from './messages';
import type { ProblemAction } from './stage-contract';
import {
  backToEditing, endRun, exportEvent, exportRequest, exportTargets, fromArchive, hasChanges, isExporting, isLocked, newItem, openFiles, removeItem,
  selectedItem, setTools, startRun, stopping, toArchive, updateFiles, workKind, type Store,
} from './store';
import { weightOf } from './sizes';

export interface Desk {
  store: Store;
  api: RecastApi;
  ask: (question: Question) => Promise<boolean>;
  /** Shows a notification and answers with the way to take it back. */
  notify: (notice: Notice, onAction?: () => void) => () => void;
}

const waitingId = 'opening';
const noticeable = 200;
const lateEvents = 1000;

/** Everything the window does that needs more than the store: files, questions, notifications and exports. */
export function createSession({ store, api, ask, notify }: Desk) {
  const state = () => store.get();
  let picking = false;
  /** Export was pressed and the folder is still being chosen. */
  let starting = false;
  let expecting: ReturnType<typeof setTimeout> | undefined;
  /** The latest reading message whose files have already arrived. */
  let arrived = 0;

  function close(files: readonly { id: string }[]) {
    const known = files.filter((file) => file.id !== waitingId);
    if (known.length) void api.removeFiles(known.map((file) => file.id));
  }

  function take(intake: Intake, replace = false) {
    stopWaiting(intake);
    const before = state();
    const { state: next, rejected } = openFiles(before, intake, replace);
    store.set(() => next);
    close(before.items.map((item) => item.file).filter((file) => !next.items.some((item) => item.file.id === file.id)));
    if (!before.items.some((item) => next.items.some(({ file }) => file.id === item.file.id))) letGo();

    const { tooMany, folders, unreadable } = intake;
    if (folders) notify(folderWords);
    if (unreadable.length) notify(unreadableWords(unreadable));
    if (tooMany) notify(tooManyWords(tooMany));
    const kind = workKind(next);
    if (rejected.length && kind) turnAway(rejected, kind);
  }

  /** Files that were turned away stay known to the main process, in case they are archived after all. */
  let held: FileInfo[] = [];
  /** Takes back the notifications that offer to archive them. */
  let offers: (() => void)[] = [];
  function turnAway(files: FileInfo[], kind: WorkKind) {
    hold(files);
    offers.push(notify(notAddedWords(files, kind, state().items.length), () => {
      if (!isExporting(state())) store.set((now) => toArchive(backToEditing(now), files.filter((file) => held.some(({ id }) => id === file.id))));
    }));
  }
  /** The files they were turned away from are gone, and the offer goes with them. */
  function letGo() {
    offers.forEach((dismiss) => dismiss());
    offers = [];
    close(held.filter((file) => !state().items.some((item) => item.file.id === file.id)));
    held = [];
  }
  /** All of the latest are kept, since the notification offers all of them. Older ones make room. */
  function hold(latest: FileInfo[]) {
    const all = [...held.filter((file) => !latest.some(({ id }) => id === file.id)), ...latest];
    const keep = Math.max(20, latest.length);
    const gone = all.slice(0, -keep);
    held = all.slice(-keep);
    close(gone.filter((file) => !state().items.some((item) => item.file.id === file.id)));
  }

  /** Shows the first file while files are read, when that takes a moment. Next to open files it only gets a tile where it would fit. */
  function expect(name: string, bytes: number, number: number) {
    if (number <= arrived) return;
    const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
    const kind = kindFor(extension);
    const waiting = { ...newItem({ id: waitingId, name, bytes, extension, kind, playable: false }), opening: true };
    clearTimeout(expecting);
    expecting = setTimeout(() => store.set((now) => {
      if (isExporting(now)) return now;
      const first = !now.items.length;
      const fits = first ? kind !== 'other' && !now.archive : now.archive || kind === workKind(now);
      return fits ? { ...now, reading: true, items: [...now.items, waiting], selected: first ? waitingId : now.selected } : { ...now, reading: true };
    }), noticeable);
  }
  function stopWaiting(intake?: Intake) {
    arrived = Math.max(arrived, intake?.reading ?? 0);
    clearTimeout(expecting);
    store.set((now) => now.reading ? { ...removeItem(now, waitingId), reading: false } : now);
  }

  async function pick(kind: Kind | undefined, replace: boolean) {
    if (picking || state().reading || isExporting(state())) return;
    picking = true;
    try {
      if (replace) {
        const changed = state().archive ? 0 : state().items.filter(hasChanges).length;
        const work = workKind(state());
        if (changed && work && !await ask(openQuestion(work, changed))) return;
      }
      const intake = await api.pickFiles(kind);
      if (isExporting(state())) {
        stopWaiting(intake);
        close(intake.files);
        return;
      }
      take(intake, replace);
    } catch (error) {
      stopWaiting();
      throw error;
    } finally { picking = false; }
  }

  async function remove(id: string) {
    const item = state().items.find((entry) => entry.file.id === id);
    if (!item || item.opening || isExporting(state()) || (isLocked(state()) && !state().archive)) return;
    if (!state().archive && hasChanges(item) && !await ask(removeQuestion(item.file.name, cropped(item.file, item.edit)))) return;
    store.set((now) => removeItem(now, id));
    close([item.file]);
    if (!state().items.length) letGo();
  }

  async function recheck() {
    if (!state().items.length) return;
    const files = await api.recheckFiles();
    store.set((now) => updateFiles(now, files.filter((file) => now.items.some((item) => item.file.id === file.id))));
  }

  async function runExport(targets: string[], { again = false, choose = true } = {}) {
    if (starting || isExporting(state())) return;
    starting = true;
    try { await go(targets, again, choose); } finally { starting = false; }
  }

  async function go(targets: string[], again: boolean, choose: boolean) {
    await recheck();
    const { items, archive, choices } = state();
    const gone = new Set(items.filter((item) => item.file.problem?.code === 'moved').map((item) => item.file.id));
    const wanted = targets.filter((id) => items.some((item) => item.file.id === id));
    if (!wanted.length) return;
    if (choose && wanted.some((id) => !gone.has(id)) && !await api.chooseFolder()) return;
    const lost = wanted.filter((id) => gone.has(id)).map((id) => ({ id, problem: 'moved' as const }));
    // A ZIP with a file missing is not the ZIP that was asked for.
    const going = archive && choices.archive.format === 'zip' && lost.length ? [] : wanted.filter((id) => !gone.has(id));
    store.set((now) => startRun(now, wanted, again));
    const folder = state().run?.folder ?? '';
    try {
      const summary = going.length ? await api.exportFiles(exportRequest(state(), going, weightOf))
        : { saved: [], failed: [], left: [], stopped: false, folder };
      await reported(summary.saved);
      store.set((now) => endRun(now, { ...summary, failed: [...lost, ...summary.failed] }));
    } catch {
      store.set((now) => endRun(now, {
        saved: [], failed: [...lost, ...going.map((id) => ({ id, problem: 'other' as const }))], left: [], stopped: false, folder,
      }));
    }
  }

  /** The answer to an export can overtake its last events, and only those have the names and sizes. */
  async function reported(ids: readonly string[]) {
    const missing = () => ids.some((id) => !state().run?.saved.some((entry) => entry.id === id));
    for (let waited = 0; missing() && waited < lateEvents; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  }

  async function checkTools() {
    if (state().toolCheck === 'checking') return;
    store.set((now) => ({ ...now, toolCheck: 'checking' }));
    try {
      const { tools, files } = await api.checkTools();
      store.set((now) => {
        const next = updateFiles(setTools(now, tools), files);
        return { ...next, toolCheck: tools.ffmpeg && tools.ghostscript ? undefined : 'still-missing' };
      });
      sortOut();
    } catch { store.set((now) => ({ ...now, toolCheck: 'still-missing' })); }
  }

  /** A video can turn out to be a sound once it has been read. Whatever no longer fits is turned away. */
  function sortOut() {
    const { items, archive } = state();
    const kind = items[0]?.file.kind;
    if (archive || !kind || items.every((item) => item.file.kind === kind)) return;
    const others = items.filter((item) => item.file.kind !== kind).map((item) => item.file);
    store.set((now) => others.reduce((next, file) => removeItem(next, file.id), now));
    if (kind === 'other') hold(others);
    else turnAway(others, kind);
  }

  async function find(id: string) {
    const file = await api.findFile(id);
    if (!file) return;
    store.set((now) => updateFiles(now, [file]));
    sortOut();
  }

  return {
    start() {
      void api.tools().then((tools) => store.set((now) => setTools(now, tools)));
      const ends = [
        api.onExportEvent((event) => store.set((now) => exportEvent(now, event))),
        api.onDroppedFiles((intake) => {
          if (isExporting(state())) {
            stopWaiting(intake);
            return void close(intake.files);
          }
          store.set(backToEditing);
          take(intake);
        }, () => stopWaiting()),
        api.onHandedFiles((intake) => {
          if (!isExporting(state())) {
            store.set(backToEditing);
            return take(intake);
          }
          stopWaiting(intake);
          // Nobody saw a drop being turned away here, so this has to say it.
          if (intake.files.length) notify(exportingWords(intake.files.map((file) => file.name)));
          close(intake.files);
        }, () => stopWaiting()),
        api.onReadingFiles(({ name, bytes, number }) => expect(name, bytes, number)),
      ];
      return () => ends.forEach((end) => end());
    },
    open: () => pick(undefined, true),
    add: () => pick(state().archive ? undefined : state().items[0]?.file.kind, false),
    remove, recheck, checkTools, find,
    install: (tool: 'ffmpeg' | 'ghostscript') => void api.openInstallPage(tool),
    async toggleArchive() {
      if (isExporting(state())) return;
      if (!state().archive) { store.set((now) => toArchive(now)); return; }
      if (fromArchive(state()).closed.length && !await ask(closeQuestion)) return;
      if (isExporting(state()) || !state().archive) return;
      const { state: next, closed } = fromArchive(state());
      store.set(() => next);
      close(closed.map((id) => ({ id })));
      if (closed.length) letGo();
    },
    solve(action: ProblemAction) {
      const id = selectedItem(state())?.file.id;
      if (!id) return;
      switch (action) {
        case 'find': return void find(id);
        case 'remove': return void remove(id);
        case 'archive': return store.set((now) => toArchive(now));
        case 'open-another': return void pick(undefined, true);
        case 'install-ffmpeg': return void api.openInstallPage('ffmpeg');
        case 'check-again': return void checkTools();
      }
    },
    export: () => runExport(exportTargets(state())),
    tryAgain(choose = false) {
      const { run } = state();
      if (run) return runExport(state().archive ? run.targets : [...run.failed.map((failure) => failure.id), ...run.left], { again: true, choose });
    },
    exportRest() {
      const { run } = state();
      if (run) return runExport(state().archive ? run.targets : run.left, { choose: false });
    },
    stop() { store.set(stopping); void api.stopExport(); },
    back: () => store.set(backToEditing),
    async showSaved() { if (!await api.showSaved()) notify(goneWords); },
  };
}

export type Session = ReturnType<typeof createSession>;
