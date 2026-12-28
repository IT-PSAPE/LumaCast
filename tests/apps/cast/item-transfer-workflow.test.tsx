// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BundleInspection, BundlePendingConnection } from '@lumacast/protocol';
import { ImportExportPanel } from '@renderer/features/items/import-export-panel';
import { BundleTransferHost } from '@renderer/features/items/bundle-transfer-host';
import { closeExportDialog, openExportDialog } from '@renderer/features/items/export-dialog';
import { resetBundleImportState } from '@renderer/features/items/bundle-import';

const fixture = vi.hoisted(() => {
  const project = {
    presentations: [{ id: 'p', title: 'Welcome', themeId: 't-p' }],
    lyrics: [{ id: 'l', title: 'Morning Song', themeId: 't-l' }, { id: 'l2', title: 'Evening Song', themeId: null }],
    presentationThemes: [{ id: 't-p', name: 'Clean' }],
    lyricThemes: [{ id: 't-l', name: 'Lyric Look' }],
    overlayThemes: [] as Array<{ id: string; name: string }>,
    overlays: [{ id: 'o-local', name: 'Lower third' }],
    stages: [] as Array<{ id: string; name: string }>,
    automations: [] as Array<{ id: string; name: string }>,
    cues: [{ id: 'cue-1', kind: 'overlay.activate', payload: { overlayId: 'o-file' }, failurePolicy: 'continue' }],
    mediaAssets: [{ id: 'asset-1', type: 'image', name: 'logo.png', src: '/missing/logo.png' }],
  };
  return {
    project,
    status: vi.fn(),
    mutateWithResult: vi.fn(async (action: (current: unknown) => Promise<{ result: unknown }>) => (await action({})).result),
    mutatePatch: vi.fn(async (action: () => Promise<unknown>) => action()),
    ask: vi.fn(),
    report: vi.fn(),
    api: {
      chooseBundleExportPath: vi.fn(),
      exportBundle: vi.fn(),
      estimateBundleExport: vi.fn(),
      chooseBundleImportPath: vi.fn(),
      inspectImportBundle: vi.fn(),
      chooseImportReplacementMediaPath: vi.fn(),
      finalizeImportBundle: vi.fn(),
      updateCue: vi.fn(async () => ({})),
      updateMediaAssetSrc: vi.fn(async () => ({})),
      getPathForFile: vi.fn((file: File) => `/drops/${file.name}`),
    },
  };
});

vi.mock('@renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({
    ...fixture.project,
    presentationsById: new Map(fixture.project.presentations.map((item) => [item.id, item])),
    lyricsById: new Map(fixture.project.lyrics.map((item) => [item.id, item])),
  }),
}));
vi.mock('@renderer/contexts/app-context', () => ({
  useCast: () => ({ setStatusText: fixture.status, mutateWithResult: fixture.mutateWithResult, mutatePatch: fixture.mutatePatch }),
}));
vi.mock('@renderer/contexts/ask-assistant-context', () => ({ useAskAssistant: () => fixture.ask }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: fixture.api, reportCastError: fixture.report }));

const noSnags: BundleInspection = { exportedAt: '', contentCount: 2, conflicts: [], connections: [] };

const pendingOverlay: BundlePendingConnection = { key: 'overlay:o-file', kind: 'overlay', name: 'Speaker Name', usedIn: ['Start of message'], cueIds: ['cue-1'] };
const pendingImage: BundlePendingConnection = { key: 'media:/missing/logo.png', kind: 'media', name: 'logo.png', usedIn: ['Welcome'], mediaType: 'image', cueIds: [], mediaAssetId: 'asset-1' };

function header(name: string) {
  return screen.getByRole('checkbox', { name: `All ${name}` });
}

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); });
}

const importedPatch = { version: 1, upserts: { lyrics: [{ id: 'l' }] }, deletes: {} };

beforeEach(() => {
  vi.clearAllMocks();
  resetBundleImportState();
  closeExportDialog();
  fixture.project.cues = [{ id: 'cue-1', kind: 'overlay.activate', payload: { overlayId: 'o-file' }, failurePolicy: 'continue' }];
  fixture.project.mediaAssets = [{ id: 'asset-1', type: 'image', name: 'logo.png', src: '/missing/logo.png' }];
  fixture.api.estimateBundleExport.mockResolvedValue({ contentCount: 6, byteSize: 25 * 1024 * 1024 });
  fixture.api.finalizeImportBundle.mockResolvedValue({ snapshot: { mediaAssets: [] }, patch: importedPatch, pending: [] });
});
afterEach(cleanup);

describe('export from Settings', () => {
  it('starts with everything ticked, sizes it, and exports what is ticked', async () => {
    render(<ImportExportPanel />);
    expect(screen.getByText('Playlists, devices and settings stay on this computer.')).toBeTruthy();
    for (const kind of ['presentations', 'lyrics', 'themes', 'overlays']) expect(header(kind).getAttribute('aria-checked')).toBe('true');
    // Kinds with nothing in them are left out.
    expect(screen.queryByRole('checkbox', { name: 'All stages' })).toBeNull();
    expect(screen.getByText(/^6 items/)).toBeTruthy();
    await settle();
    expect(screen.getByText('6 items, about 25 MB')).toBeTruthy();
    expect(fixture.api.estimateBundleExport).toHaveBeenLastCalledWith(expect.objectContaining({ includeMedia: true }));

    // Opening a kind and unticking one item leaves its box half ticked.
    fireEvent.click(screen.getByRole('button', { name: 'Lyrics' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Evening Song' }));
    expect(header('lyrics').getAttribute('aria-checked')).toBe('mixed');
    // The kind's box picks the whole kind again, then none of it.
    fireEvent.click(header('lyrics'));
    expect(header('lyrics').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(header('lyrics'));
    expect(header('lyrics').getAttribute('aria-checked')).toBe('false');

    fireEvent.click(screen.getByRole('switch', { name: 'Include media files' }));
    await settle();
    expect(fixture.api.estimateBundleExport).toHaveBeenLastCalledWith(expect.objectContaining({ includeMedia: false }));

    fixture.api.chooseBundleExportPath.mockResolvedValue('/tmp/out.cst');
    fixture.api.exportBundle.mockResolvedValue({ filePath: '/tmp/out.cst', contentCount: 4 });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export…' })); });
    expect(fixture.api.exportBundle).toHaveBeenCalledWith('/tmp/out.cst', {
      itemIds: ['p'], themeIds: ['t-p', 't-l'], overlayIds: ['o-local'], stageIds: [], automationIds: [], includeMedia: false,
    });
    expect(fixture.status).toHaveBeenCalledWith('Exported 4 items.');
  });

  it('ticks new things while nothing has been changed, and forgets deleted ones after a change', async () => {
    const lyrics = fixture.project.lyrics;
    try {
      const view = render(<ImportExportPanel />);
      fixture.project.lyrics = [...lyrics, { id: 'l3', title: 'Night Song', themeId: null }];
      view.rerender(<ImportExportPanel />);
      expect(header('lyrics').getAttribute('aria-checked')).toBe('true');
      expect(screen.getByText(/^7 items/)).toBeTruthy();

      // Once something is changed, the picks are the person's own.
      fireEvent.click(header('overlays'));
      fixture.project.lyrics = [...lyrics, { id: 'l3', title: 'Night Song', themeId: null }, { id: 'l4', title: 'Late Song', themeId: null }];
      view.rerender(<ImportExportPanel />);
      expect(header('lyrics').getAttribute('aria-checked')).toBe('mixed');
      // A ticked item that is deleted is neither counted nor exported.
      fixture.project.lyrics = lyrics.filter((item) => item.id !== 'l2');
      view.rerender(<ImportExportPanel />);
      expect(header('lyrics').getAttribute('aria-checked')).toBe('true');
      expect(screen.getByText(/^4 items/)).toBeTruthy();
    } finally {
      fixture.project.lyrics = lyrics;
    }
  });

  it('cannot export nothing, and does nothing when the save dialog is cancelled', async () => {
    render(<ImportExportPanel />);
    for (const kind of ['presentations', 'lyrics', 'themes', 'overlays']) fireEvent.click(header(kind));
    expect(screen.getByText('Nothing selected')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Export…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(header('presentations'));
    fixture.api.chooseBundleExportPath.mockResolvedValue(null);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export…' })); });
    expect(fixture.api.exportBundle).not.toHaveBeenCalled();
  });
});

describe('export from the library', () => {
  it('ticks only the chosen item and its theme', async () => {
    render(<BundleTransferHost />);
    act(() => openExportDialog([{ type: 'lyric', id: 'l' }]));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/^2 items/)).toBeTruthy();
    expect(within(dialog).getByRole('checkbox', { name: 'All lyrics' }).getAttribute('aria-checked')).toBe('mixed');
    expect(within(dialog).getByRole('checkbox', { name: 'All themes' }).getAttribute('aria-checked')).toBe('mixed');
    expect(within(dialog).getByRole('checkbox', { name: 'All presentations' }).getAttribute('aria-checked')).toBe('false');
    fixture.api.chooseBundleExportPath.mockResolvedValue('/tmp/song.cst');
    fixture.api.exportBundle.mockResolvedValue({ filePath: '/tmp/song.cst', contentCount: 2 });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Export…' })); });
    expect(fixture.api.chooseBundleExportPath).toHaveBeenCalledWith('Morning Song');
    expect(fixture.api.exportBundle).toHaveBeenCalledWith('/tmp/song.cst', expect.objectContaining({ itemIds: ['l'], themeIds: ['t-l'] }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('an export that fails', () => {
  const full = new Error("Error invoking remote method 'cast:exportBundle': Error: ENOSPC: no space left on device, write");
  const reason = 'The disk is full. Free some space, then try again.';

  it('says why in the dialog, and takes it back with the next attempt', async () => {
    render(<BundleTransferHost />);
    act(() => openExportDialog([{ type: 'lyric', id: 'l' }]));
    const dialog = await screen.findByRole('dialog');
    fixture.api.chooseBundleExportPath.mockResolvedValue('/usb/song.cst');
    fixture.api.exportBundle.mockRejectedValueOnce(full);
    const button = () => within(dialog).getByRole('button', { name: 'Export…' });
    await act(async () => { fireEvent.click(button()); });
    expect(within(dialog).getByRole('alert').textContent).toBe(reason);
    fixture.api.chooseBundleExportPath.mockResolvedValue(null);
    await act(async () => { fireEvent.click(button()); });
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('says why in Settings', async () => {
    render(<ImportExportPanel />);
    fixture.api.chooseBundleExportPath.mockResolvedValue('/usb/all.cst');
    fixture.api.exportBundle.mockRejectedValueOnce(full);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export…' })); });
    expect(screen.getByText(reason)).toBeTruthy();
  });
});

describe('import', () => {
  it('says why a dropped file was not imported', async () => {
    render(<BundleTransferHost />);
    fixture.api.inspectImportBundle.mockRejectedValueOnce(new Error("Error invoking remote method 'cast:inspectImportBundle': Error: This file is damaged."));
    const drop = () => act(async () => { fireEvent.drop(window, { dataTransfer: { files: [new File(['x'], 'Sunday.cst')] } }); });
    await drop();
    expect(fixture.report).toHaveBeenCalledExactlyOnceWith('Import Sunday.cst', 'This file is damaged.');
    fixture.api.inspectImportBundle.mockResolvedValue(noSnags);
    await drop();
    expect(fixture.report).toHaveBeenCalledOnce();
  });

  it('just imports when nothing needs a choice', async () => {
    render(<><ImportExportPanel /><BundleTransferHost /></>);
    fixture.api.chooseBundleImportPath.mockResolvedValue('/files/Riverside Church.cst');
    fixture.api.inspectImportBundle.mockResolvedValue(noSnags);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose file…' })); });
    expect(fixture.api.finalizeImportBundle).toHaveBeenCalledWith('/files/Riverside Church.cst', { decisions: [], connections: [] });
    // Undoing an import must cover what it added, not the whole project.
    await expect(fixture.mutateWithResult.mock.calls[0][0]({})).resolves.toMatchObject({ change: { kind: 'patch', patch: importedPatch } });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Riverside Church.cst was added.')).toBeTruthy();
  });

  it('asks about things that already exist, starting each on Skip', async () => {
    render(<BundleTransferHost />);
    fixture.api.chooseBundleImportPath.mockResolvedValue('/files/Riverside Church.cst');
    fixture.api.inspectImportBundle.mockResolvedValue({
      ...noSnags,
      conflicts: [
        { key: 'lyric:a', kind: 'lyric', name: 'Morning Song' },
        { key: 'theme:b', kind: 'theme', name: 'Lyric Look' },
      ],
    });
    const { actions } = await importFromHook();
    await act(async () => { await actions.chooseAndImport(); });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Import Riverside Church')).toBeTruthy();
    expect(within(dialog).getByText('2 items already exist')).toBeTruthy();
    const songChoice = within(dialog).getByRole('group', { name: 'Morning Song' });
    expect(within(songChoice).getByRole('button', { name: 'Skip' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(within(within(dialog).getByRole('group', { name: 'All items' })).getByRole('button', { name: 'Replace' }));
    fireEvent.click(within(within(dialog).getByRole('group', { name: 'Lyric Look' })).getByRole('button', { name: 'Keep both' }));
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Import' })); });
    expect(fixture.api.finalizeImportBundle).toHaveBeenCalledWith('/files/Riverside Church.cst', {
      decisions: [{ key: 'lyric:a', action: 'replace' }, { key: 'theme:b', action: 'keep-both' }],
      connections: [],
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lets connections be made in the dialog or left for later, and Cancel imports nothing', async () => {
    render(<BundleTransferHost />);
    fixture.api.chooseBundleImportPath.mockResolvedValue('/files/Riverside Church.cst');
    fixture.api.inspectImportBundle.mockResolvedValue({
      ...noSnags,
      connections: [
        { key: 'overlay:o-file', kind: 'overlay', name: 'Speaker Name', usedIn: ['Start of message'] },
        { key: 'media:/missing/logo.png', kind: 'media', name: 'logo.png', usedIn: ['Welcome', 'Close'], mediaType: 'image' },
      ],
    });
    const { actions } = await importFromHook();
    await act(async () => { await actions.chooseAndImport(); });
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('2 things need connecting')).toBeTruthy();
    expect(within(dialog).getByText('Image in Welcome and Close')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fixture.api.finalizeImportBundle).not.toHaveBeenCalled();

    await act(async () => { await actions.chooseAndImport(); });
    dialog = await screen.findByRole('dialog');
    fixture.api.chooseImportReplacementMediaPath.mockResolvedValue('/new/logo.png');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Choose file…' })); });
    expect(fixture.api.chooseImportReplacementMediaPath).toHaveBeenCalledWith('image');
    expect(within(dialog).getByRole('button', { name: 'logo.png' })).toBeTruthy();
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Import' })); });
    expect(fixture.api.finalizeImportBundle).toHaveBeenCalledWith('/files/Riverside Church.cst', {
      decisions: [],
      connections: [{ key: 'media:/missing/logo.png', replacementPath: '/new/logo.png' }],
    });
  });

  it('lists what still needs connecting after the import, and drops each row once it is connected', async () => {
    fixture.api.chooseBundleImportPath.mockResolvedValue('/files/Riverside Church.cst');
    fixture.api.inspectImportBundle.mockResolvedValue(noSnags);
    // The renderer sees masked sources; the row's source right after the import is the baseline.
    fixture.api.finalizeImportBundle.mockResolvedValue({ snapshot: { mediaAssets: [{ id: 'asset-1', src: '/missing/logo.png' }] }, pending: [pendingOverlay, pendingImage] });
    const view = render(<ImportExportPanel />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose file…' })); });
    expect(screen.getByText('2 things need connecting')).toBeTruthy();
    expect(screen.getByText('Overlay in Start of message')).toBeTruthy();
    expect(screen.queryByText('Drop a LumaCast file here')).toBeNull();

    // A failed relink leaves the row; a chosen file clears it, even when it is
    // the very same file and so the library row's source does not change.
    fixture.api.chooseImportReplacementMediaPath.mockResolvedValue('/new/logo.png');
    fixture.api.updateMediaAssetSrc.mockRejectedValueOnce(new Error('Expected image media.'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose file…' })); });
    expect(fixture.status).toHaveBeenCalledWith('Expected image media.');
    expect(screen.getByText('2 things need connecting')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose file…' })); });
    expect(fixture.api.updateMediaAssetSrc).toHaveBeenLastCalledWith('asset-1', `cast-media://${encodeURIComponent('/new/logo.png')}`);
    expect(screen.getByText('1 thing needs connecting')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Ask Assistant' }));
    expect(fixture.ask).toHaveBeenCalledWith(expect.stringContaining('- Speaker Name: Overlay in Start of message'));

    // The project now has the file, and the cue points at an overlay here.
    fixture.project.mediaAssets = [{ id: 'asset-1', type: 'image', name: 'logo.png', src: 'cast-media://library/abc.png' }];
    fixture.project.cues = [{ id: 'cue-1', kind: 'overlay.activate', payload: { overlayId: 'o-local' }, failurePolicy: 'continue' }];
    view.rerender(<ImportExportPanel />);
    expect(screen.queryByText(/need(s)? connecting/)).toBeNull();
    expect(screen.getByText('Riverside Church.cst was added.')).toBeTruthy();
    // With nothing left to connect, the drop zone is back.
    expect(screen.getByText('Drop a LumaCast file here')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Riverside Church.cst was added.')).toBeNull();
  });

  it('shows a file it cannot read as an error, without a dialog', async () => {
    render(<><ImportExportPanel /><BundleTransferHost /></>);
    fixture.api.chooseBundleImportPath.mockResolvedValue('/files/broken.cst');
    fixture.api.inspectImportBundle.mockRejectedValue(new Error('Invalid bundle archive.'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose file…' })); });
    expect(screen.getByText('Invalid bundle archive.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fixture.api.finalizeImportBundle).not.toHaveBeenCalled();
  });

  it('imports a .cst dropped anywhere in the window, and leaves other files alone', async () => {
    render(<BundleTransferHost />);
    fixture.api.inspectImportBundle.mockResolvedValue(noSnags);
    const drop = (name: string) => {
      const event = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(event, 'dataTransfer', { value: { files: [new File(['x'], name)], types: ['Files'] } });
      window.dispatchEvent(event);
      return event;
    };
    let event: DragEvent;
    await act(async () => { event = drop('photo.png'); });
    expect(event!.defaultPrevented).toBe(false);
    expect(fixture.api.inspectImportBundle).not.toHaveBeenCalled();
    await act(async () => { event = drop('Riverside Church.cst'); });
    expect(event!.defaultPrevented).toBe(true);
    expect(fixture.api.inspectImportBundle).toHaveBeenCalledWith('/drops/Riverside Church.cst');
    await waitFor(() => expect(fixture.api.finalizeImportBundle).toHaveBeenCalled());
  });
});

/** The import actions, outside any one screen: the same store the host and Settings read. */
async function importFromHook() {
  const { renderHook } = await import('@testing-library/react');
  const { useBundleImport } = await import('@renderer/features/items/bundle-import');
  return renderHook(() => useBundleImport()).result.current;
}
