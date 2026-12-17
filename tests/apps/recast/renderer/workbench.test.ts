import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { needsEdit } from '../../../../apps/recast/renderer/model';
import { useWorkbench } from '../../../../apps/recast/renderer/useWorkbench';
import { EXPORT_CANCELLED_MESSAGE, type ExportRequest, type FileInfo, type Intake, type RecastApi } from '../../../../apps/recast/shared/api';

const image = (id: string): FileInfo => ({
  id, name: id + '.jpeg', bytes: 100, category: 'image', extension: 'jpeg', width: 40, height: 30, previewable: true,
});
const csv: FileInfo = { id: 'table', name: 'table.csv', bytes: 7, extension: 'csv', category: 'data', previewable: false };

async function start(files: FileInfo[]) {
  let drop: (intake: Intake) => void = () => { throw new Error('Drop listener missing'); };
  const api = {
    configuration: vi.fn(async () => ({ outputFolder: '/one', tools: { media: true, ghostscript: true } })),
    pickFiles: vi.fn(async () => ({ files, errors: [] })),
    onDroppedFiles: vi.fn((listener: typeof drop) => { drop = listener; return vi.fn(); }),
    removeFiles: vi.fn(async () => {}),
    chooseFolder: vi.fn(async () => '/two'),
    preview: vi.fn(async () => ({})),
    exportFiles: vi.fn(async ({ ids }: ExportRequest) => [{ id: ids[0] + '-out', name: 'result', bytes: 5 }]),
    cancelExport: vi.fn(async () => {}),
    reveal: vi.fn(async () => {}),
    openOutputFolder: vi.fn(async () => {}),
  } satisfies RecastApi;
  vi.stubGlobal('recast', api);
  const hook = renderHook(useWorkbench);
  await waitFor(() => expect(hook.result.current.configuration.outputFolder).toBe('/one'));
  await act(() => hook.result.current.pick());
  return { current: () => hook.result.current, api, drop: (incoming: FileInfo[]) => drop({ files: incoming, errors: [] }) };
}

afterEach(() => vi.unstubAllGlobals());

describe('Recast batch workflow', () => {
  it('keeps operation, selected file, and archive settings per workspace while sharing file drafts', async () => {
    const { current } = await start([image('one'), image('two'), csv]);
    act(() => current().select('table'));
    act(() => current().changeWorkspace('image'));
    act(() => current().select('two'));
    act(() => current().changeMode('edit'));
    act(() => current().changeSettings({ ...current().settings!, rotation: 90 }));
    act(() => current().changeWorkspace('data'));
    expect(current().workspaceModes).toEqual(['convert', 'archive']);
    act(() => current().changeMode('edit'));
    expect(current().mode).toBe('convert');
    act(() => current().changeMode('archive'));
    act(() => current().changeSettings({ format: 'gz', quality: 75 }));
    act(() => current().changeWorkspace('archive'));
    expect(current().workspaceModes).toEqual(['archive']);
    expect(current().mode).toBe('archive');
    expect(current().archive.format).toBe('zip');
    act(() => current().changeWorkspace('image'));
    expect(current().mode).toBe('edit');
    expect(current().active?.file.id).toBe('two');
    act(() => current().changeWorkspace('all'));
    expect(current().active?.file.id).toBe('table');
    expect(current().mode).toBe('convert');
    act(() => current().changeMode('edit'));
    expect(current().targets.map((item) => item.file.id)).toEqual(['two']);
    act(() => current().changeWorkspace('data'));
    expect(current().mode).toBe('archive');
    expect(current().archive.format).toBe('gz');
  });

  it('only changes visible files, retains mismatched additions and filters the native picker', async () => {
    const { current, api } = await start([image('one'), csv]);
    act(() => current().changeWorkspace('image'));
    const other = { ...csv, id: 'notes', name: 'notes.csv' };
    api.pickFiles.mockResolvedValueOnce({ files: [image('two'), other], errors: [] });
    await act(() => current().pick());
    expect(api.pickFiles).toHaveBeenLastCalledWith('image');
    expect(current().notice).toMatchObject({ viewAll: true, text: '1 file of another type is in All files.' });
    expect(current().workspaceCounts).toMatchObject({ all: 4, image: 2, data: 2 });
    expect(current().items.map((item) => item.file.id)).toEqual(['one', 'two']);
    act(() => current().select('notes'));
    expect(current().active?.file.id).toBe('one');
    act(() => current().setAllIncluded(false));
    expect(current().allItems.filter((item) => item.excluded).map((item) => item.file.id)).toEqual(['one', 'two']);
    act(() => current().toggleIncluded('notes'));
    expect(current().allItems.at(-1)?.excluded).toBeFalsy();
    await act(() => current().remove(current().allItems.map((item) => item.file.id)));
    expect(api.removeFiles).toHaveBeenCalledWith(['one', 'two']);
    expect(current().items).toHaveLength(0);
    act(() => current().changeWorkspace('all'));
    expect(current().items.map((item) => item.file.id)).toEqual(['table', 'notes']);
  });

  it('maintains separate successful ZIPs with overlapping members and excludes hidden sources', async () => {
    const { current, api } = await start([image('one'), csv]);
    act(() => current().changeMode('archive'));
    await act(() => current().run());
    expect(api.exportFiles.mock.calls[0][0].ids).toEqual(['one', 'table']);
    act(() => current().changeWorkspace('image'));
    act(() => current().changeMode('archive'));
    expect(current().repeat).toBe(false);
    api.exportFiles.mockResolvedValueOnce([{ id: 'images-zip', name: 'images.zip', bytes: 20 }]);
    await act(() => current().run());
    expect(api.exportFiles.mock.calls[1][0].ids).toEqual(['one']);
    act(() => current().changeWorkspace('all'));
    expect(current().repeat).toBe(true);
    expect(current().resultFor(current().items[0])).toMatchObject({ state: 'done', outputs: [{ id: 'one-out' }] });
    act(() => current().changeWorkspace('image'));
    expect(current().resultFor(current().items[0])).toMatchObject({ state: 'done', outputs: [{ id: 'images-zip' }] });
  });

  it('validates only the visible workspace and keeps its export scope fixed until completion', async () => {
    const pdf: FileInfo = { ...csv, category: 'pdf', id: 'document', extension: 'pdf', name: 'document.pdf', pages: 101 };
    const { current, api, drop } = await start([pdf, csv]);
    expect(current().invalid?.file.id).toBe('document');
    act(() => current().changeWorkspace('data'));
    expect(current().invalid).toBeUndefined();
    let finish!: () => void;
    api.exportFiles.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve([{ id: 'converted', name: 'table.json', bytes: 10 }]);
    }));
    let batch!: Promise<void>;
    await act(async () => { batch = current().run(); });
    expect(current().progress).toMatchObject({ current: 1, total: 1, name: 'table.csv' });
    act(() => current().changeWorkspace('all'));
    expect(current().workspace).toBe('data');
    act(() => drop([image('new')]));
    await act(async () => { finish(); await batch; });
    expect(current().notice).toMatchObject({ viewAll: true, outputId: 'converted' });
    expect(api.exportFiles.mock.calls[0][0].ids).toEqual(['table']);
    expect(current().items.map((item) => item.file.id)).toEqual(['table']);
    act(() => current().changeWorkspace('all'));
    expect(current().workspaceCounts.all).toBe(3);
    expect(current().invalid?.file.id).toBe('document');
  });
  it('exports checked files, retries only pending files, and scopes saved rows to the chosen destination', async () => {
    const { current, api } = await start([image('one'), image('two'), csv]);
    act(() => current().toggleIncluded('two'));
    api.exportFiles.mockRejectedValueOnce(new Error('Destination is full.'));
    await act(() => current().run());
    expect(api.exportFiles.mock.calls.map(([job]) => job.ids)).toEqual([['one'], ['table']]);
    expect(current().targets.map((item) => item.file.id)).toEqual(['one']);
    expect(current().resultFor(current().items[0])).toMatchObject({ state: 'error', message: 'Destination is full.' });
    await act(() => current().run());
    expect(current().repeat).toBe(true);
    act(() => current().changeMode('compress'));
    expect(current().resultFor(current().items[0])).toBeUndefined();
    act(() => current().changeMode('convert'));
    expect(current().resultFor(current().items[0])?.state).toBe('done');
    await act(() => current().run());
    const originalOutput = current().notice?.outputId;
    expect(originalOutput).toBe('one-out');
    await act(() => current().chooseFolder());
    expect(current().repeat).toBe(false);
    expect(current().resultFor(current().items[0])).toBeUndefined();
    await act(() => current().reveal(current().notice!.outputId!));
    expect(api.reveal).toHaveBeenCalledWith(originalOutput);
  });

  it('requires an actual edit, surfaces invalid selected drafts, and applies format and quality without copying a crop', async () => {
    const { current, api } = await start([image('one'), image('two'), image('excluded'), csv]);
    act(() => current().changeMode('edit'));
    expect(current().targets).toHaveLength(0);
    act(() => current().toggleIncluded('excluded'));
    act(() => current().changeSettings({ ...current().settings!, crop: { x: 80, y: 0, width: 12, height: 8 } }));
    act(() => current().select('two'));
    expect(current().invalid?.file.id).toBe('one');
    await act(() => current().run());
    expect(api.exportFiles).not.toHaveBeenCalled();
    act(() => current().changeSettings({ ...current().settings!, quality: 72, format: 'webp' }));
    expect(current().applicable.map((item) => item.file.id)).toEqual(['one']);
    act(() => current().applyToOthers());
    expect(current().items[0].drafts?.edit).toEqual({ quality: 72, format: 'webp', crop: { x: 80, y: 0, width: 12, height: 8 } });
    expect(current().items[2].drafts).toBeUndefined();
    act(() => current().select('one'));
    act(() => current().changeSettings({ ...current().settings!, crop: { x: 0, y: 0, width: 12, height: 8 } }));
    expect(current().invalid).toBeUndefined();
    expect(current().targets.map((item) => item.file.id)).toEqual(['one', 'two']);
    await act(() => current().run());
    expect(api.exportFiles.mock.calls[1][0].settings.crop).toBeUndefined();
  });

  it('recognizes equivalent full-frame, full-duration, and full-page ranges as untouched', () => {
    const jpeg = image('source');
    expect(needsEdit({ file: jpeg, drafts: { edit: { format: 'jpg', quality: 85, crop: { x: 0, y: 0, width: 40, height: 30 }, resizeWidth: 40 } } })).toBe(true);
    expect(needsEdit({ file: { ...jpeg, extension: 'mp3', category: 'audio', duration: 12 }, drafts: { edit: { format: 'mp3', quality: 85, start: 0, end: 12 } } })).toBe(true);
    expect(needsEdit({ file: { ...jpeg, extension: 'pdf', category: 'pdf', pages: 4 }, drafts: { edit: { format: 'pdf', quality: 85, firstPage: 1, lastPage: 4 } } })).toBe(true);
  });

  it('rebuilds a ZIP when its members change, with individual GZIP scope', async () => {
    const { current, api } = await start([image('one'), image('two'), csv]);
    act(() => current().changeMode('archive'));
    await act(() => current().run());
    expect(api.exportFiles.mock.calls[0][0].ids).toEqual(['one', 'two', 'table']);
    expect(current().repeat).toBe(true);
    act(() => current().toggleIncluded('two'));
    expect(current().repeat).toBe(false);
    expect(current().resultFor(current().items[0])).toBeUndefined();
    await act(() => current().run());
    expect(api.exportFiles.mock.calls[1][0].ids).toEqual(['one', 'table']);
    act(() => current().changeSettings({ ...current().archive, format: 'gz' }));
    expect(current().repeat).toBe(false);
    await act(() => current().run());
    expect(api.exportFiles.mock.calls.slice(2).map(([job]) => job.ids)).toEqual([['one'], ['table']]);
    act(() => current().setAllIncluded(false));
    expect(current().targets).toHaveLength(0);
    act(() => current().setAllIncluded(true));
    expect(current().targets.map((item) => item.file.id)).toEqual(['two']);
  });

  it('keeps progress fixed across a drop, cancels active and remaining jobs, and retains completed work', async () => {
    const { current, api, drop } = await start([image('one'), image('two'), image('three')]);
    let rejectExport: (error: Error) => void = () => { throw new Error('Missing active export'); };
    api.exportFiles.mockResolvedValueOnce([{ id: 'saved', name: 'one.png', bytes: 25 }])
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectExport = reject; }));
    api.cancelExport.mockImplementationOnce(async () => { rejectExport(new Error(EXPORT_CANCELLED_MESSAGE)); });
    let batch: Promise<void>;
    await act(async () => { batch = current().run(); });
    expect(current().progress).toMatchObject({ current: 2, total: 3, name: 'two.jpeg' });
    act(() => drop([csv]));
    expect(current().items).toHaveLength(3);
    await act(async () => { await current().cancel(); await batch; });
    expect(api.exportFiles).toHaveBeenCalledTimes(2);
    expect(current().busy).toBe(false);
    expect(current().notice).toMatchObject({ text: 'Export stopped. 1 file saved. 1 file added to the queue.', outputId: 'saved' });
    expect(current().resultFor(current().items[0])?.state).toBe('done');
    expect(current().resultFor(current().items[1])).toBeUndefined();
    expect(current().targets.map((item) => item.file.id)).toEqual(['two', 'three', 'table']);
  });
});
