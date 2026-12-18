// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BundleInspection } from '@lumacast/protocol';
import type { Playlist } from '@lumacast/composition';
import { ImportExportPanel } from '@renderer/features/items/import-export-panel';
import { useDeckImportExport } from '@renderer/features/items/use-deck-import-export';

const fixture = vi.hoisted(() => ({
  presentations: [{ id: 'p', title: 'Welcome' }],
  lyrics: [{ id: 'l', title: 'Morning Song' }],
  playlists: [{ id: 'list', name: 'Sunday', icon: null, order: 0, createdAt: '', updatedAt: '' }],
  status: vi.fn(),
  mutate: vi.fn(async (action: () => Promise<unknown>) => action()),
  api: {
    chooseBundleExportPath: vi.fn(),
    exportBundle: vi.fn(),
    chooseBundleImportPath: vi.fn(),
    inspectImportBundle: vi.fn(),
    chooseImportReplacementMediaPath: vi.fn(),
    finalizeImportBundle: vi.fn(),
  },
}));

vi.mock('@renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ presentations: fixture.presentations, lyrics: fixture.lyrics }),
}));
vi.mock('@renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: { playlists: fixture.playlists }, mutate: fixture.mutate, setStatusText: fixture.status }),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: fixture.api }));

const inspection: BundleInspection = {
  exportedAt: '', itemCount: 1, themeCount: 0, mediaReferenceCount: 2, overlayCount: 1,
  stageCount: 1, playlistCount: 1,
  items: [{ id: 'l', title: 'Morning Song', type: 'lyric', slideCount: 2, themeId: null }],
  themes: [], overlays: [{ id: 'o', name: 'Logo', type: 'text' }],
  stages: [{ id: 's', name: 'Confidence' }],
  playlists: [{ id: 'list', name: 'Sunday', entryCount: 1, separatorCount: 1 }],
  mediaReferences: [],
  brokenReferences: [
    { source: 'missing.png', elementTypes: ['image'], occurrenceCount: 1, itemTitles: ['Morning Song'], themeNames: [], overlayNames: [], stageNames: [] },
    { source: 'shared.mov', elementTypes: ['image', 'video'], occurrenceCount: 2, itemTitles: [], themeNames: ['Theme'], overlayNames: ['Logo'], stageNames: ['Confidence'] },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  fixture.presentations = [{ id: 'p', title: 'Welcome' }];
  fixture.lyrics = [{ id: 'l', title: 'Morning Song' }];
  fixture.playlists = [{ id: 'list', name: 'Sunday', icon: null, order: 0, createdAt: '', updatedAt: '' }];
});
afterEach(cleanup);

describe('item transfer', () => {
  it('filters and selects across item types, exports with extras, and clears selection', async () => {
    fixture.api.chooseBundleExportPath.mockResolvedValue('/tmp/sunday.cst');
    fixture.api.exportBundle.mockResolvedValue({ itemCount: 2 });
    render(<ImportExportPanel />);
    expect(screen.getByText('2 items · 1 playlist', { exact: false })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter by name' }), { target: { value: ' morning ' } });
    expect(screen.queryByText('Welcome')).toBeNull();
    expect(screen.getByText('2 items · 1 playlist', { exact: false })).toBeTruthy();
    fireEvent.click(screen.getByText('Morning Song'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter by name' }), { target: { value: 'Welcome' } });
    expect(screen.getByText('Morning Song')).toBeTruthy();
    expect(screen.getByText('1 selected')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter by name' }), { target: { value: '' } });
    fireEvent.click(screen.getByText('Sunday'));
    fireEvent.click(screen.getByText('Advanced'));
    fireEvent.click(screen.getByText('Include overlays'));
    expect(screen.getByText('Sunday, Morning Song')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export (2)' })); });
    expect(fixture.api.chooseBundleExportPath).toHaveBeenCalledWith('cast-bundle-2');
    expect(fixture.api.exportBundle).toHaveBeenCalledWith(['l'], '/tmp/sunday.cst', {
      includeAllThemes: false, includeOverlays: true, includeStages: false, playlistIds: ['list'],
    });
    expect(screen.getByText('Exported 2 items, 1 playlist, overlays.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('Nothing selected')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('inspects a bundle, requires decisions, handles replacement cancellation and retries a failed import', async () => {
    fixture.api.chooseBundleImportPath.mockResolvedValue('/tmp/in.cst');
    fixture.api.inspectImportBundle.mockResolvedValue(inspection);
    fixture.api.chooseImportReplacementMediaPath
      .mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Picker failed')).mockResolvedValueOnce('/tmp/replacement.png');
    fixture.api.finalizeImportBundle.mockRejectedValueOnce(new Error('Disk full')).mockResolvedValueOnce({});
    render(<ImportExportPanel />);
    fireEvent.click(screen.getByRole('tab', { name: 'Import' }));
    expect(screen.getByText('No bundle loaded')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose bundle…' })); });
    expect(screen.getByText('Choose an action for missing.png')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Import 1 item' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Used as both image and video.')).toBeTruthy();
    const image = screen.getByRole('group', { name: 'Broken reference action for missing.png' });
    const mixed = screen.getByRole('group', { name: 'Broken reference action for shared.mov' });
    expect((within(mixed).getByText('Replace') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(image).getByText('Replace'));
    expect(screen.getByText('Choose a replacement file for missing.png')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose File' })); });
    expect(screen.getByText('No replacement file selected.')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose File' })); });
    expect(screen.getByText('Picker failed')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Import 1 item' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose File' })); });
    expect(screen.queryByText('Picker failed')).toBeNull();
    expect(fixture.api.chooseImportReplacementMediaPath).toHaveBeenCalledWith('image');
    fireEvent.click(within(mixed).getByText('Leave Broken'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 item' })); });
    expect(screen.getByText('Disk full')).toBeTruthy();
    expect(screen.getByText('/tmp/replacement.png')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 item' })); });
    expect(fixture.api.finalizeImportBundle).toHaveBeenLastCalledWith('/tmp/in.cst', [
      { source: 'missing.png', action: 'replace', replacementPath: '/tmp/replacement.png' },
      { source: 'shared.mov', action: 'leave', replacementPath: undefined },
    ]);
    expect(screen.getByText('Imported 1 item.')).toBeTruthy();
    expect(screen.getByText('No bundle loaded')).toBeTruthy();
  });

  it('exports individual items, playlists and the workspace, and reports cancellation and failure', async () => {
    const { result, rerender } = renderHook(() => useDeckImportExport());
    const playlist = fixture.playlists[0] as Playlist;
    await act(async () => { await result.current.actions.exportSelected(); });
    expect(fixture.api.chooseBundleExportPath).not.toHaveBeenCalled();
    fixture.api.chooseBundleExportPath.mockResolvedValueOnce(null).mockResolvedValue('/tmp/out.cst');
    await act(async () => { await result.current.actions.exportItem({ id: 'l', title: 'Morning Song', type: 'lyric' }); });
    expect(fixture.api.exportBundle).not.toHaveBeenCalled();
    fixture.api.exportBundle.mockRejectedValueOnce(new Error('Cannot write')).mockResolvedValue({ itemCount: 2 });
    await act(async () => { await result.current.actions.exportPlaylist(playlist); });
    expect(result.current.state.message).toBe('Cannot write');
    expect(result.current.state.exportInFlight).toBe(false);
    await act(async () => { await result.current.actions.exportWorkspace(); });
    expect(fixture.api.exportBundle).toHaveBeenLastCalledWith(['p', 'l'], '/tmp/out.cst', {
      includeAllThemes: true, includeOverlays: true, includeStages: true, playlistIds: ['list'],
    });
    act(() => { result.current.actions.toggleItemId('l'); result.current.actions.togglePlaylistId('list'); });
    fixture.lyrics = [];
    fixture.playlists = [];
    rerender();
    expect(result.current.state.selectedCount).toBe(0);
  });

  it('retains a review on inspection failure, permits clearing, and validates mixed media choices', async () => {
    const { result } = renderHook(() => useDeckImportExport());
    fixture.api.chooseBundleImportPath.mockResolvedValueOnce(null).mockResolvedValue('/tmp/in.cst');
    fixture.api.inspectImportBundle.mockRejectedValueOnce(new Error('Invalid bundle')).mockResolvedValue(inspection);
    await act(async () => { await result.current.actions.chooseImportBundle(); });
    expect(result.current.state.inspection).toBeNull();
    await act(async () => { await result.current.actions.chooseImportBundle(); });
    expect(result.current.state.message).toBe('Invalid bundle');
    await act(async () => { await result.current.actions.chooseImportBundle(); });
    await act(async () => { await result.current.actions.chooseReplacementPath('shared.mov'); });
    expect(result.current.state.message).toContain('both image and video');
    expect(fixture.api.chooseImportReplacementMediaPath).not.toHaveBeenCalled();
    act(() => { result.current.actions.setBrokenReferenceAction('missing.png', 'remove'); });
    await act(async () => { await result.current.actions.finalizeImport(); });
    expect(fixture.api.finalizeImportBundle).not.toHaveBeenCalled();
    act(() => { result.current.actions.clearImportReview(); });
    expect(result.current.state.inspection).toBeNull();
    expect(result.current.state.decisionMap.size).toBe(0);
  });

  it('filters by type, toggles selections and exports the entire workspace from the card', async () => {
    fixture.api.chooseBundleExportPath.mockResolvedValue('/tmp/workspace.cst');
    fixture.api.exportBundle.mockResolvedValue({ itemCount: 2 });
    render(<ImportExportPanel />);
    fireEvent.click(screen.getByText('Lyrics'));
    expect(screen.getByText('Morning Song')).toBeTruthy();
    expect(screen.queryByText('Welcome')).toBeNull();
    expect(screen.queryByText('Sunday')).toBeNull();
    fireEvent.click(screen.getByText('Presentations'));
    expect(screen.getByText('Welcome')).toBeTruthy();
    fireEvent.click(screen.getByText('Playlists'));
    const playlist = screen.getByText('Sunday');
    fireEvent.click(playlist);
    fireEvent.click(playlist);
    expect(screen.getByText('Nothing selected')).toBeTruthy();
    fireEvent.click(screen.getByText('Advanced'));
    fireEvent.click(screen.getByText('Include all themes'));
    fireEvent.click(screen.getByText('Include page layouts (stages)'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export workspace' })); });
    expect(fixture.api.chooseBundleExportPath).toHaveBeenCalledWith('cast-workspace');
    expect(fixture.api.exportBundle).toHaveBeenCalledWith(['p', 'l'], '/tmp/workspace.cst', {
      includeAllThemes: true, includeOverlays: true, includeStages: true, playlistIds: ['list'],
    });
  }, 20000);

  it('suggests names for a single selection and ignores concurrent export requests', async () => {
    const { result } = renderHook(() => useDeckImportExport());
    let finish!: (path: string | null) => void;
    fixture.api.chooseBundleExportPath.mockImplementationOnce(() => new Promise<string | null>((resolve) => { finish = resolve; }));
    act(() => { result.current.actions.toggleItemId('l'); });
    let pending!: Promise<void>;
    act(() => { pending = result.current.actions.exportSelected(); });
    expect(result.current.state.exportInFlight).toBe(true);
    await act(async () => { await result.current.actions.exportWorkspace(); });
    expect(fixture.api.chooseBundleExportPath).toHaveBeenCalledTimes(1);
    expect(fixture.api.chooseBundleExportPath).toHaveBeenCalledWith('Morning Song');
    await act(async () => { finish(null); await pending; });
    act(() => { result.current.actions.toggleItemId('l'); result.current.actions.togglePlaylistId('list'); });
    fixture.api.chooseBundleExportPath.mockResolvedValueOnce(null);
    await act(async () => { await result.current.actions.exportSelected(); });
    expect(fixture.api.chooseBundleExportPath).toHaveBeenLastCalledWith('cast-playlist-Sunday');
    act(() => { result.current.actions.togglePlaylistId('list'); });
    expect(result.current.state.selectedCount).toBe(0);
  });

  it('ignores a second import chooser while the first is open', async () => {
    const { result } = renderHook(() => useDeckImportExport());
    let finish!: (path: string | null) => void;
    fixture.api.chooseBundleImportPath.mockImplementationOnce(() => new Promise<string | null>((resolve) => { finish = resolve; }));
    let pending!: Promise<void>;
    act(() => { pending = result.current.actions.chooseImportBundle(); });
    expect(result.current.state.importInFlight).toBe(true);
    await act(async () => { await result.current.actions.chooseImportBundle(); });
    expect(fixture.api.chooseBundleImportPath).toHaveBeenCalledTimes(1);
    await act(async () => { finish(null); await pending; });
    expect(result.current.state.importInFlight).toBe(false);
  });

  it('shows the empty workspace and distinguishes an empty filter result', () => {
    const view = render(<ImportExportPanel />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter by name' }), { target: { value: 'absent' } });
    expect(screen.getByText('Nothing matches your filter.')).toBeTruthy();
    fixture.presentations = [];
    fixture.lyrics = [];
    fixture.playlists = [];
    view.rerender(<ImportExportPanel />);
    expect(screen.getByText(/Nothing to export yet/)).toBeTruthy();
  });
});
