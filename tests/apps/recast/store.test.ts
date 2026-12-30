import type { Crop } from '@lumacast/media-model';
import { describe, expect, it, vi } from 'vitest';
import type { ExportEvent, ExportSummary, FileInfo, Intake, RecastApi, Tools } from '../../../apps/recast/shared/api';
import { createSession } from '../../../apps/recast/renderer/session';
import { fitToTools } from '../../../apps/recast/renderer/choices';
import {
  backToEditing, blocked, blockedBy, blockWords, choose, chooseShape, choicesOf, createStore, cropAll, editFile, endRun, exportEvent, exportCount, exportRequest, exportTargets, firstState,
  fromArchive, hasChanges, openFiles, outcomeOf, removeItem, selectedItem, setTools, startRun, step, toArchive, turn, updateFiles, workKind, type State,
} from '../../../apps/recast/renderer/store';
import type { Notice } from '../../../apps/recast/renderer/messages';
import type { ShapeId } from '../../../apps/recast/renderer/framing';
import { inputs, kindFor } from '../../../apps/recast/shared/kinds';
import { weightOf } from '../../../apps/recast/renderer/sizes';

const tools: Tools = { ffmpeg: true, ghostscript: true, formats: ['mp4', 'mov', 'webm', 'mkv', 'mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aiff'], codecs: ['h264', 'h265', 'av1', 'vp9'] };
const picture = (id: string, more: Partial<FileInfo> = {}): FileInfo => ({ id, name: `${id}.jpg`, bytes: 1000, extension: 'jpg', kind: 'picture', width: 600, height: 400, playable: false, ...more });
const video = (id: string, more: Partial<FileInfo> = {}): FileInfo => ({ id, name: `${id}.mov`, bytes: 1000, extension: 'mov', kind: 'video', width: 1920, height: 1080, duration: 100, hasAudio: true, playable: true, ...more });
const pdf = (more: Partial<FileInfo> = {}): FileInfo => ({ id: 'pdf', name: 'a.pdf', bytes: 1000, extension: 'pdf', kind: 'pdf', pages: 3, hasText: true, playable: false, ...more });
const table = (more: Partial<FileInfo> = {}): FileInfo => ({ id: 'csv', name: 'a.csv', bytes: 1000, extension: 'csv', kind: 'data', rows: 10, columns: 2, playable: false, ...more });
const other: FileInfo = { id: 'key', name: 'a.key', bytes: 5, extension: 'key', kind: 'other', playable: false };
const intake = (files: FileInfo[], more: Partial<Intake> = {}): Intake => ({ files, tooMany: 0, folders: 0, unreadable: [], alreadyOpen: [], ...more });
const opened = (...files: FileInfo[]): State => openFiles(setTools(firstState, tools), intake(files)).state;
const ids = (state: State) => state.items.map((item) => item.file.id);
const summary = (more: Partial<ExportSummary> = {}): ExportSummary => ({ saved: [], failed: [], left: [], stopped: false, folder: 'Movies', ...more });

describe('opening files', () => {
  it('opens files of one kind and selects the first', () => {
    const state = opened(picture('a'), picture('b'));
    expect([workKind(state), state.selected, state.archive]).toEqual(['picture', 'a', false]);
  });
  it('puts different kinds that arrive together in an archive', () => {
    expect(workKind(opened(picture('a'), video('b')))).toBe('archive');
    expect(workKind(opened(other, { ...other, id: 'key2' }))).toBe('archive');
  });
  it('turns away another kind while one is open', () => {
    const { state, rejected } = openFiles(opened(picture('a')), intake([video('v'), picture('b')]));
    expect(ids(state)).toEqual(['a', 'b']);
    expect(state.selected).toBe('b');
    expect(rejected.map((file) => file.id)).toEqual(['v']);
    expect(ids(toArchive(state, rejected))).toEqual(['a', 'b', 'v']);
  });
  it('replaces a lone file that cannot be converted', () => {
    expect(ids(openFiles(opened(other), intake([video('v')])).state)).toEqual(['v']);
  });
  it('selects a file that was already open, and keeps it when it is opened again', () => {
    const state = opened(picture('a'), picture('b'));
    expect(openFiles(state, intake([], { alreadyOpen: [picture('b')] })).state.selected).toBe('b');
    expect(ids(openFiles(state, intake([], { alreadyOpen: [picture('b')] }), true).state)).toEqual(['b']);
  });
  it('opens a file again that was turned away before', () => {
    const state = opened(picture('a'));
    expect(ids(openFiles(state, intake([], { alreadyOpen: [video('v')] }), true).state)).toEqual(['v']);
    const added = openFiles(state, intake([], { alreadyOpen: [picture('b'), video('v')] }));
    expect(ids(added.state)).toEqual(['a', 'b']);
    expect(added.state.selected).toBe('b');
    expect(added.rejected.map((file) => file.id)).toEqual(['v']);
  });
  it('keeps format and quality for the next files but drops a typed size', () => {
    const state = choose(choose(opened(picture('a')), { format: 'webp', quality: 40 }), { totalBytes: 500 });
    const next = openFiles(state, intake([picture('b')]), true).state;
    expect(choicesOf(next)).toMatchObject({ format: 'webp' });
    expect(choicesOf(next)).not.toHaveProperty('totalBytes', 500);
  });
  it('leaves an archive of one kind with its files, and one of several kinds without', () => {
    expect(ids(fromArchive(toArchive(opened(picture('a'), picture('b')))).state)).toEqual(['a', 'b']);
    expect(fromArchive(opened(picture('a'), video('v')))).toMatchObject({ closed: ['a', 'v'], state: { items: [], archive: false } });
  });
});

describe('kinds of files', () => {
  it('takes camera files for video, and no extension for two kinds', () => {
    expect(['ts', 'mts', 'm2ts'].map(kindFor)).toEqual(['video', 'video', 'video']);
    const all = Object.values(inputs).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('the row', () => {
  it('selects the neighbour of a removed file', () => {
    const state = opened(picture('a'), picture('b'), picture('c'));
    expect(removeItem({ ...state, selected: 'c' }, 'c').selected).toBe('b');
    expect(removeItem(state, 'a').selected).toBe('b');
    expect(removeItem(opened(picture('a')), 'a').selected).toBeNull();
  });
  it('stops at both ends', () => {
    const state = opened(picture('a'), picture('b'));
    expect([step(state, -1).selected, step(state, 1).selected, step(state, 9).selected]).toEqual(['a', 'b', 'b']);
  });
  it('drops the changes of a file that is another one now, and keeps them when it only moved', () => {
    const state = editFile(opened(picture('a')), 'a', { light: 20 });
    expect(updateFiles(state, [picture('a', { problem: { code: 'moved' } })]).items[0]!.edit).toEqual({ light: 20 });
    expect(updateFiles(state, [picture('a', { width: 50 })]).items[0]!.edit).toEqual({});
  });
});

describe('changes', () => {
  it('knows a change from a value put back', () => {
    const state = editFile(opened(video('v')), 'v', { gain: 3 });
    expect(hasChanges(state.items[0]!)).toBe(true);
    expect(hasChanges(editFile(state, 'v', { gain: 0, start: 0, end: 100, speed: 1, pagesOut: [] }).items[0]!)).toBe(false);
  });
  it('does not count saved changes', () => {
    const state = editFile(opened(video('v')), 'v', { gain: 3 });
    expect(hasChanges({ ...state.items[0]!, saved: true })).toBe(false);
  });
  it('keeps a shape when the picture is turned', () => {
    const state = turn(chooseShape(opened(picture('a')), 'a', '16:9'), 'a');
    const { crop, rotation } = state.items[0]!.edit;
    expect(rotation).toBe(90);
    expect(crop!.height / crop!.width).toBeCloseTo(16 / 9, 1);
  });
  it('turns the crop somebody framed instead of making a new one', () => {
    const framed = (crop: Crop, shape: ShapeId) => editFile(chooseShape(opened(picture('a', { width: 3000, height: 2000 })), 'a', shape), 'a', { crop });
    const cropOf = (state: State) => state.items[0]!.edit.crop;
    const wide = { x: 1000, y: 800, width: 640, height: 360 };
    expect(cropOf(turn(framed(wide, '16:9'), 'a'))).toEqual({ x: 1140, y: 660, width: 360, height: 640 });
    const square = { x: 10, y: 20, width: 300, height: 300 };
    expect(cropOf(turn(framed(square, 'square'), 'a'))).toEqual(square);
    expect(cropOf(turn(framed(wide, 'free'), 'a'))).toEqual(wide);
  });
  it('fits a turned crop into the picture and has the first one back after another turn', () => {
    const first = { x: 0, y: 156, width: 3000, height: 1688 };
    const once = turn(editFile(chooseShape(opened(picture('a', { width: 3000, height: 2000 })), 'a', '16:9'), 'a', { crop: first }), 'a');
    expect(once.items[0]!.edit.crop).toEqual({ x: 937, y: 0, width: 1125, height: 2000 });
    expect(turn(once, 'a').items[0]!.edit.crop).toEqual(first);
  });
  it('gives every picture the shape on screen and leaves their other changes', () => {
    let state = opened(picture('a'), picture('b', { width: 400, height: 1000 }));
    state = cropAll(chooseShape(editFile(state, 'b', { light: 9 }), 'a', 'square'));
    const [, b] = state.items;
    expect(b!.edit).toMatchObject({ light: 9, crop: { width: 400, height: 400 } });
    expect(b!.shape).toBe('square');
  });
  it('changes nothing during an export', () => {
    const state = startRun(opened(picture('a')), ['a']);
    expect(editFile(state, 'a', { light: 1 })).toBe(state);
    expect(choose(state, { quality: 1 })).toBe(state);
  });
  it('offers the first format the tools can make', () => {
    const state = setTools(opened(video('v')), { ...tools, formats: ['webm', 'mp3'], codecs: ['vp9'] });
    expect(choicesOf(state)).toMatchObject({ format: 'webm', codec: 'vp9' });
  });
});

describe('whether Export is possible', () => {
  it('needs a file that can be used', () => {
    expect(blocked(firstState)).toBe('nothing');
    // Nothing counts as missing before main has looked.
    expect(firstState.tools).toMatchObject({ ffmpeg: true, ghostscript: true });
    expect(fitToTools(firstState.choices, firstState.tools)).toEqual(firstState.choices);
    expect(blocked(opened(picture('a', { problem: { code: 'moved' } })))).toBe('nothing');
    expect(blocked(opened(picture('a', { problem: { code: 'moved' } }), picture('b')))).toBeNull();
  });
  it('needs the start before the end', () => { expect(blocked(editFile(opened(video('v')), 'v', { start: 5, end: 5 }))).toBe('times'); });
  it('names what a PDF lacks', () => {
    const state = opened(pdf());
    expect(blocked(editFile(state, 'pdf', { pagesOut: [1, 2, 3] }))).toBe('nothing-kept');
    expect(blocked(choose(opened(pdf({ hasText: false })), { format: 'txt' }))).toBe('no-text');
    expect(blocked(choose(opened(pdf({ pages: 101 })), { format: 'png' }))).toBe('many-pages');
    expect(blocked(setTools(editFile(state, 'pdf', { pagesOut: [1] }), { ...tools, ghostscript: false }))).toBe('needs-ghostscript');
  });
  it('needs one name for each JSON column, but only for the kept ones', () => {
    const columnNames = new Map([['csv', ['Name', 'Name']]]);
    const state = choose(opened(table()), { format: 'json' });
    expect(blocked(state, { columnNames })).toBe('same-names');
    expect(blocked(editFile(state, 'csv', { columnsOut: [1] }), { columnNames })).toBeNull();
    expect(blocked(editFile(state, 'csv', { headerRow: false }), { columnNames })).toBeNull();
  });
  it('names the file, which may not be the one on screen', () => {
    const state = editFile(opened(pdf(), pdf({ id: 'minutes', name: 'minutes.pdf' })), 'minutes', { pagesOut: [1, 2, 3] });
    const block = blockedBy(state)!;
    expect(block).toMatchObject({ reason: 'nothing-kept', file: { name: 'minutes.pdf' } });
    expect(blockWords(state, block, false)).toBe('No pages kept in minutes.pdf');
    expect(blockWords({ ...state, selected: 'minutes' }, block, false)).toBe('Keep at least one page');
    const talk = editFile(opened(video('a'), video('talk')), 'talk', { start: 9, end: 3 });
    expect(blockWords(talk, blockedBy(talk)!, false)).toBe('Set the end after the start in talk.mov');
  });
  it('says what is wrong with the longest side while its field is hidden', () => {
    const state = choose(opened(picture('a')), { longestSide: 90_000 });
    expect(blockWords(state, blockedBy(state)!, false)).toBe('Longest side: enter 1 to 12,247 px');
    expect(blockWords(state, blockedBy(state)!, true)).toBeNull();
  });
  it('asks for one page or column when none is kept', () => {
    const pages = editFile(opened(pdf()), 'pdf', { pagesOut: [1, 2, 3] });
    expect(blockWords(pages, blockedBy(pages)!, false)).toBe('Keep at least one page');
    const columns = editFile(opened(table()), 'csv', { columnsOut: [0, 1] });
    expect(blockWords(columns, blockedBy(columns)!, false)).toBe('Keep at least one column');
  });
  it('counts what Export will make: pictures for the kept pages of a PDF', () => {
    expect(exportCount(opened(picture('a'), picture('b')))).toEqual({ kind: 'picture', count: 2 });
    const pages = choose(editFile(opened(pdf({ pages: 150 })), 'pdf', { pagesOut: [1, 2] }), { format: 'png' });
    expect(blocked(pages)).toBe('many-pages');
    expect(exportCount(pages)).toEqual({ kind: 'picture', count: 148 });
    expect(exportCount(choose(pages, { format: 'pdf' }))).toEqual({ kind: 'pdf', count: 1 });
  });
  it('counts a video for every part kept apart, unless they are joined', () => {
    const cuts = [{ start: 10, end: 20 }, { start: 50, end: 50 }];
    const state = editFile(opened(video('a'), video('b')), 'a', { cuts });
    expect(exportCount(state)).toEqual({ kind: 'video', count: 2 });
    expect(exportCount(editFile(state, 'a', { separate: true }))).toEqual({ kind: 'video', count: 4 });
    expect(exportRequest(editFile(state, 'a', { separate: true }), ['a', 'b'], weightOf).files).toMatchObject([{ id: 'a', edit: { cuts, separate: true } }, { id: 'b' }]);
  });
  it('knows a split as a change, but not how parts would be saved', () => {
    const item = opened(video('a')).items[0]!;
    expect(hasChanges({ ...item, edit: { separate: true } })).toBe(false);
    expect(hasChanges({ ...item, edit: { cuts: [{ start: 5, end: 5 }] } })).toBe(true);
  });
  it('refuses a side that is too long and a size that is too small', () => {
    const state = opened(picture('a'));
    expect(blocked(choose(state, { longestSide: 90_000 }))).toBe('longest-side');
    expect(blocked(choose(state, { totalBytes: 5 }), { tooSmall: true })).toBe('too-small');
  });
});

describe('an export', () => {
  const three = () => startRun(opened(video('a'), video('b'), video('c')), ['a', 'b', 'c']);
  const saved = (id: string): ExportEvent => ({ type: 'saved', id, name: `${id}.mp4`, bytes: 10, files: 1 });

  it('follows the file being exported and never goes back', () => {
    let state = exportEvent(three(), { type: 'started', id: 'b' });
    state = exportEvent(exportEvent(state, { type: 'progress', fraction: 0.5 }), { type: 'progress', fraction: 0.4 });
    expect([state.selected, state.run!.fraction]).toEqual(['b', 0.5]);
  });
  it('stays with a file until it is made when several are made at once', () => {
    let state = three();
    const shown = (event: ExportEvent) => { state = exportEvent(state, event); return [state.selected, state.run!.current]; };
    expect(shown({ type: 'started', id: 'a' })).toEqual(['a', 'a']);
    expect(shown({ type: 'started', id: 'b' })).toEqual(['a', 'a']);
    expect(shown(saved('b'))).toEqual(['a', 'a']);
    expect(shown({ type: 'started', id: 'c' })).toEqual(['a', 'a']);
    expect(shown({ type: 'failed', id: 'a', problem: 'other' })).toEqual(['c', 'c']);
    expect(shown(saved('c'))).toEqual(['c', 'c']);

    // A slow one is not gone back to.
    state = three();
    for (const id of ['a', 'b', 'c']) shown({ type: 'started', id });
    expect(shown(saved('a'))).toEqual(['c', 'c']);
    expect(shown(saved('c'))).toEqual(['c', 'c']);
  });
  it('covers what is not saved yet once it was stopped, until something changes', () => {
    let state = endRun(exportEvent(three(), saved('a')), summary({ saved: ['a'], left: ['b', 'c'], stopped: true }));
    expect(outcomeOf(state.run!)).toBe('stopped');
    state = backToEditing(state);
    expect(exportTargets(state)).toEqual(['b', 'c']);
    expect(exportTargets(choose(state, { quality: 20 }))).toEqual(['a', 'b', 'c']);
    expect(exportTargets(editFile(state, 'a', { gain: 1 }))).toEqual(['a', 'b', 'c']);
  });
  it('shows the file that failed and adds up the passes', () => {
    let state = endRun(exportEvent(three(), saved('a')), summary({ failed: [{ id: 'c', problem: 'disk-full' }] }));
    expect([state.selected, outcomeOf(state.run!)]).toEqual(['c', 'some-failed']);
    state = endRun(exportEvent(startRun(state, ['c'], true), saved('c')), summary());
    expect(state.run!.saved.map((entry) => entry.id)).toEqual(['a', 'c']);
    expect(outcomeOf(state.run!)).toBe('done');
  });
  it('forgets a removed file, and ends once nothing in it failed any more', () => {
    const zip = { ...toArchive(opened(picture('a'), picture('b'), picture('c'))) };
    const failed = (...problems: [string, 'moved' | 'disk-full'][]) =>
      endRun(startRun(zip, ['a', 'b', 'c']), summary({ failed: problems.map(([id, problem]) => ({ id, problem })) }));
    expect(removeItem(failed(['b', 'moved']), 'b').run).toBeNull();
    const two = removeItem(failed(['a', 'moved'], ['b', 'moved']), 'b');
    expect(two.run).toMatchObject({ targets: ['a', 'c'], failed: [{ id: 'a' }] });
    const stopped = endRun(startRun(opened(picture('a'), picture('b')), ['a', 'b']), summary({ stopped: true, left: ['a', 'b'] }));
    expect(removeItem(stopped, 'a').run).toMatchObject({ left: ['b'] });
    expect(removeItem(stopped, 'nobody')).toBe(stopped);
  });
  it('marks only moved files when a ZIP could not be made', () => {
    const start = startRun(toArchive(opened(picture('a'), picture('b'))), ['a', 'b']);
    const events = (['a', 'b'] as const).reduce((now, id) => exportEvent(now, { type: 'failed', id, problem: id === 'a' ? 'moved' : 'disk-full' }), start);
    const marks = (state: State) => state.items.map((item) => item.failed);
    expect(marks(events)).toEqual([true, false]);
    expect(marks(endRun(events, summary({ failed: [{ id: 'a', problem: 'moved' }, { id: 'b', problem: 'disk-full' }] })))).toEqual([true, false]);
    const gzip = startRun(choose(toArchive(opened(picture('a'))), { format: 'gz' }), ['a']);
    expect(marks(endRun(gzip, summary({ failed: [{ id: 'a', problem: 'disk-full' }] })))).toEqual([true]);
  });
  it('shares a typed size when only some files are exported', () => {
    const state = choose(opened(video('a', { duration: 100 }), video('b', { duration: 300 })), { totalBytes: 4000 });
    expect(exportRequest(state, ['b'], weightOf).choices).toMatchObject({ totalBytes: 3000 });
    expect(exportRequest(state, ['a', 'b'], weightOf).choices).toMatchObject({ totalBytes: 4000 });
  });
});

describe('the session', () => {
  function desk(state: State, api: Partial<RecastApi> = {}, answer = true) {
    const store = createStore(state);
    const ask = vi.fn(async () => answer);
    const dismiss = vi.fn();
    const notify = vi.fn((_notice: Notice, _onAction?: () => void) => dismiss);
    const full = {
      removeFiles: vi.fn(async () => undefined), recheckFiles: vi.fn(async () => []), chooseFolder: vi.fn(async () => '/Movies'),
      exportFiles: vi.fn(async () => summary()), pickFiles: vi.fn(async () => intake([picture('new')])), onHandedFiles: () => () => undefined, ...api,
    } as unknown as RecastApi;
    return { store, ask, notify, dismiss, api: full, session: createSession({ store, api: full, ask, notify }) };
  }

  it('asks before losing changes, and only then', async () => {
    const plain = desk(opened(picture('a')));
    await plain.session.remove('a');
    expect(plain.ask).not.toHaveBeenCalled();
    expect(plain.store.get().items).toHaveLength(0);

    const changed = desk(editFile(opened(picture('a')), 'a', { light: 5 }), {}, false);
    await changed.session.remove('a');
    await changed.session.open();
    expect(changed.ask).toHaveBeenCalledTimes(2);
    expect(changed.api.pickFiles).not.toHaveBeenCalled();
    expect(ids(changed.store.get())).toEqual(['a']);
  });
  it('closes the files it replaces', async () => {
    const { session, store, api } = desk(opened(picture('a')));
    await session.open();
    expect(ids(store.get())).toEqual(['new']);
    expect(api.removeFiles).toHaveBeenCalledWith(['a']);
  });
  it('reports a file that vanished before the export', async () => {
    const { session, store } = desk(opened(picture('a'), picture('b')), {
      recheckFiles: async () => [picture('b', { problem: { code: 'moved' } })],
      exportFiles: async () => { store.set((now) => exportEvent(now, { type: 'saved', id: 'a', name: 'a.jpg', bytes: 1, files: 1 })); return summary({ saved: ['a'] }); },
    });
    await session.export();
    expect(store.get().run).toMatchObject({ phase: 'ended', saved: [{ id: 'a' }], failed: [{ id: 'b', problem: 'moved' }] });
  });
  it('closes picked files when an export has started meanwhile', async () => {
    let pick: (picked: Intake) => void = () => undefined;
    const { session, store, api } = desk(opened(picture('a')), { pickFiles: () => new Promise((resolve) => { pick = resolve; }) });
    const adding = session.add();
    store.set((now) => startRun(now, ['a']));
    pick(intake([picture('late')]));
    await adding;
    expect(ids(store.get())).toEqual(['a']);
    expect(api.removeFiles).toHaveBeenCalledWith(['late']);
  });
  it('can archive every file that was just turned away', async () => {
    const videos = Array.from({ length: 30 }, (_, index) => video(`v${index}`));
    const { session, store, api, notify } = desk(opened(picture('a')), { pickFiles: async () => intake(videos) });
    await session.add();
    expect(api.removeFiles).not.toHaveBeenCalled();
    notify.mock.lastCall![1]!();
    expect(store.get().items).toHaveLength(31);
  });
  it('forgets files that were turned away long ago, but not ones that are open now', async () => {
    const batch = (name: string) => Array.from({ length: 30 }, (_, index) => video(`${name}${index}`));
    const { session, api } = desk(opened(picture('a')), { pickFiles: vi.fn<RecastApi['pickFiles']>().mockResolvedValueOnce(intake(batch('x'))).mockResolvedValueOnce(intake(batch('y'))) });
    await session.add();
    await session.add();
    expect(api.removeFiles).toHaveBeenCalledExactlyOnceWith(batch('x').map((file) => file.id));
  });
  it('does not export when no folder is chosen, nor twice at once', async () => {
    const none = desk(opened(picture('a')), { chooseFolder: async () => null });
    await none.session.export();
    expect(none.store.get().run).toBeNull();

    const twice = desk(opened(picture('a')));
    await Promise.all([twice.session.export(), twice.session.export()]);
    expect(twice.api.chooseFolder).toHaveBeenCalledTimes(1);
    expect(twice.api.exportFiles).toHaveBeenCalledTimes(1);
  });
  it('tries only the failed files again, in the same folder', async () => {
    const exportFiles = vi.fn(async () => summary({ failed: [{ id: 'b', problem: 'took-too-long' as const }] }));
    const { session, api } = desk(opened(picture('a'), picture('b')), { exportFiles });
    await session.export();
    await session.tryAgain();
    expect(exportFiles.mock.lastCall as unknown).toMatchObject([{ files: [{ id: 'b' }] }]);
    expect(api.chooseFolder).toHaveBeenCalledTimes(1);
  });
  it('does not make a ZIP when one of its files has moved', async () => {
    const { session, store, api } = desk(opened(picture('a'), video('v')), { recheckFiles: async () => [video('v', { problem: { code: 'moved' } })] });
    await session.export();
    expect(api.exportFiles).not.toHaveBeenCalled();
    expect(store.get().run!.failed).toEqual([{ id: 'v', problem: 'moved' }]);
  });
  it('waits for the last events when the answer comes first', async () => {
    let send: (event: ExportEvent) => void = () => undefined;
    const { session, store } = desk(opened(picture('a')), {
      tools: async () => tools, onDroppedFiles: () => () => undefined, onReadingFiles: () => () => undefined, onExportEvent: (listener) => { send = listener; return () => undefined; },
      exportFiles: async () => {
        setTimeout(() => send({ type: 'saved', id: 'a', name: 'a.jpg', bytes: 7, files: 1 }), 30);
        return summary({ saved: ['a'] });
      },
    });
    session.start();
    await session.export();
    expect(store.get().run).toMatchObject({ phase: 'ended', saved: [{ id: 'a', bytes: 7 }] });
  });
  it('shows a file that takes a moment to read, and takes it away when reading fails', async () => {
    vi.useFakeTimers();
    try {
      let reading: (file: { name: string; bytes: number; count: number; number: number }) => void = () => undefined;
      let fail: () => void = () => undefined;
      const { session, store } = desk(firstState, {
        tools: async () => tools, onExportEvent: () => () => undefined,
        onReadingFiles: (listener) => { reading = listener; return () => undefined; },
        onDroppedFiles: (_listener, onFailure) => { fail = onFailure; return () => undefined; },
      });
      session.start();
      reading({ name: 'long.mov', bytes: 9, count: 1, number: 1 });
      expect(store.get().items).toHaveLength(0);
      vi.advanceTimersByTime(1000);
      expect(store.get().items).toMatchObject([{ opening: true, file: { name: 'long.mov', kind: 'video' } }]);
      fail();
      expect(store.get().items).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });
  it('does not wait for files that have already arrived', async () => {
    vi.useFakeTimers();
    try {
      let reading: (file: { name: string; bytes: number; count: number; number: number }) => void = () => undefined;
      const { session, store } = desk(firstState, {
        tools: async () => tools, onExportEvent: () => () => undefined, onDroppedFiles: () => () => undefined,
        onReadingFiles: (listener) => { reading = listener; return () => undefined; },
        pickFiles: async () => ({ ...intake([picture('a')]), reading: 1 }),
      });
      session.start();
      await session.open();
      reading({ name: 'a.jpg', bytes: 9, count: 1, number: 1 });
      vi.advanceTimersByTime(1000);
      expect(store.get().reading).toBe(false);
      expect(ids(store.get())).toEqual(['a']);
    } finally { vi.useRealTimers(); }
  });
  it('shows what is being read next to the open files, and waits with Export', () => {
    vi.useFakeTimers();
    try {
      let reading: (file: { name: string; bytes: number; count: number; number: number }) => void = () => undefined;
      let drop: (dropped: Intake) => void = () => undefined;
      const { session, store, api } = desk(opened(picture('a')), {
        tools: async () => tools, onExportEvent: () => () => undefined,
        onReadingFiles: (listener) => { reading = listener; return () => undefined; },
        onDroppedFiles: (listener) => { drop = listener; return () => undefined; },
      });
      session.start();
      reading({ name: 'b.jpg', bytes: 9, count: 1, number: 1 });
      vi.advanceTimersByTime(1000);
      expect(store.get()).toMatchObject({ reading: true, selected: 'a', items: [{ file: { id: 'a' } }, { opening: true, file: { name: 'b.jpg' } }] });
      expect(blocked(store.get())).toBe('opening');
      void session.open();
      expect(api.pickFiles).not.toHaveBeenCalled();
      drop(intake([picture('b')]));
      expect(store.get()).toMatchObject({ reading: false, selected: 'b' });
      expect(ids(store.get())).toEqual(['a', 'b']);
      // Another kind gets no tile between the pictures, but is waited for all the same.
      reading({ name: 'long.mov', bytes: 9, count: 1, number: 2 });
      vi.advanceTimersByTime(1000);
      expect(store.get().reading).toBe(true);
      expect(ids(store.get())).toEqual(['a', 'b']);
    } finally { vi.useRealTimers(); }
  });
  it('adds files another program hands over, but not during an export', async () => {
    let hand: (handed: Intake) => void = () => undefined;
    let finish: () => void = () => undefined;
    const { session, store, api, notify } = desk(opened(video('a')), {
      tools: async () => tools, onExportEvent: () => () => undefined, onReadingFiles: () => () => undefined, onDroppedFiles: () => () => undefined,
      onHandedFiles: (listener) => { hand = listener; return () => undefined; },
      exportFiles: () => new Promise((resolve) => { finish = () => resolve(summary()); }),
    });
    session.start();
    hand(intake([video('b')]));
    expect(ids(store.get())).toEqual(['a', 'b']);
    expect(store.get().selected).toBe('b');

    const exporting = session.export();
    await vi.waitFor(() => expect(store.get().run?.phase).toBe('running'));
    hand(intake([video('c')]));
    expect(ids(store.get())).toEqual(['a', 'b']);
    expect(store.get().run?.phase).toBe('running');
    expect(api.removeFiles).toHaveBeenCalledExactlyOnceWith(['c']);
    expect(notify).toHaveBeenCalledExactlyOnceWith({ title: `${video('c').name} was not added`, text: 'Add files after this export.' });
    finish();
    await exporting;
    hand(intake([video('c')]));
    expect(ids(store.get())).toEqual(['a', 'b', 'c']);
  });
  it('takes the offer to archive away with the files it was about', async () => {
    const turned = async () => {
      const it = desk(opened(picture('a')), { pickFiles: vi.fn<RecastApi['pickFiles']>().mockResolvedValueOnce(intake([video('v')])).mockResolvedValue(intake([picture('new')])) });
      await it.session.add();
      expect(it.notify).toHaveBeenCalledOnce();
      return it;
    };
    const added = await turned();
    await added.session.add();
    expect(added.dismiss).not.toHaveBeenCalled();
    const replaced = await turned();
    await replaced.session.open();
    expect(replaced.dismiss).toHaveBeenCalledOnce();
    expect(replaced.api.removeFiles).toHaveBeenCalledWith(['v']);
    const closed = await turned();
    await closed.session.remove('a');
    expect(closed.dismiss).toHaveBeenCalledOnce();
  });
  it('asks before Archive goes off when that closes the files', async () => {
    const no = desk(opened(picture('a'), video('v')), {}, false);
    await no.session.toggleArchive();
    expect(no.ask).toHaveBeenCalledWith({ title: 'Close these files?', text: 'Files of different types cannot stay open together.', confirm: 'Close Files' });
    expect(no.store.get()).toMatchObject({ archive: true, items: [{}, {}] });
    const yes = desk(opened(picture('a'), video('v')));
    await yes.session.toggleArchive();
    expect(yes.store.get()).toMatchObject({ archive: false, items: [] });
    const same = desk(toArchive(opened(picture('a'), picture('b'))));
    await same.session.toggleArchive();
    expect(same.ask).not.toHaveBeenCalled();
    expect(same.store.get()).toMatchObject({ archive: false, items: [{}, {}] });
  });
  it('says when an export breaks off', async () => {
    const { session, store } = desk(opened(picture('a')), { exportFiles: async () => { throw new Error('gone'); } });
    await session.export();
    expect(store.get().run).toMatchObject({ phase: 'ended', failed: [{ id: 'a', problem: 'other' }] });
    expect(selectedItem(store.get())!.failed).toBe(true);
  });
});
