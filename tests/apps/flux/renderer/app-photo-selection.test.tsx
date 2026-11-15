import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfirmProvider, OverlayStackProvider } from '@lumacast/ui';
import { neutralRecipe, type AppState, type Photo, type RemovedBatch } from '@lumacast/photo-model';
import type { DesktopAPI } from '../../../../apps/flux/shared/desktop-api';
import type { AppCommand } from '../../../../apps/flux/shared/app-command';
import type { PhotoCommandMap, PhotoCommandResult } from '../../../../apps/flux/shared/photo-command';

let appState: AppState;
let removedPhotos: Photo[] = [];
let deltaVersion = 0;
let removedBatchesOverride: RemovedBatch[] = [];
let getAppStateOverride: (() => Promise<AppState>) | undefined;
let onChangeListener: (() => void) | undefined;
let menuCommandListener: ((command: AppCommand) => void) | undefined;
let applyEditsOverride: ((args: PhotoCommandMap['apply_edits']['args']) => Promise<PhotoCommandResult<'apply_edits'>>) | undefined;
let updatePhotosMetadataOverride: ((args: PhotoCommandMap['update_photos_metadata']['args']) => Promise<PhotoCommandResult<'update_photos_metadata'>>) | undefined;
let importPhotosOverride: ((args: PhotoCommandMap['import_photos']['args']) => Promise<PhotoCommandResult<'import_photos'>>) | undefined;
let restorePhotosOverride: ((args: PhotoCommandMap['restore_photos_to_library']['args']) => Promise<PhotoCommandResult<'restore_photos_to_library'>>) | undefined;
let setSelectionOverride: ((args: PhotoCommandMap['set_selection']['args']) => Promise<void>) | undefined;
const command = vi.fn(async (name: string, args?: any) => {
  if (name === 'get_app_delta') {
    // The renderer reads the catalog as a delta; this fake always answers with the full state.
    const state = getAppStateOverride ? await getAppStateOverride() : structuredClone(appState);
    return { ...state, version: ++deltaVersion, full: state, upserts: [], removed: [], order: null };
  }
  if (name === 'list_removed_photos') return removedBatchesOverride;
  if (name === 'set_selection') {
    if (setSelectionOverride) return setSelectionOverride(args);
    appState.selection = [...args.ids];
    onChangeListener?.();
    return;
  }
  if (name === 'remove_photos_from_library') {
    const ids = new Set<string>(args.ids);
    removedPhotos = appState.photos.filter((photo) => ids.has(photo.id));
    appState.photos = appState.photos.filter((photo) => !ids.has(photo.id));
    appState.selection = appState.selection.filter((id) => !ids.has(id));
    onChangeListener?.();
    return args.ids;
  }
  if (name === 'restore_photos_to_library') {
    if (restorePhotosOverride) return restorePhotosOverride(args);
    appState.photos = [...appState.photos, ...removedPhotos.filter((photo) => args.ids.includes(photo.id))];
    onChangeListener?.();
    return args.ids;
  }
  if (name === 'update_photos_metadata') {
    if (updatePhotosMetadataOverride) return updatePhotosMetadataOverride(args);
    const { ids, ...metadata } = args;
    for (const id of args.ids) {
      const photo = appState.photos.find((item) => item.id === id);
      if (photo) Object.assign(photo, metadata);
    }
    onChangeListener?.();
    return ids;
  }
  if (name === 'import_photos') {
    if (importPhotosOverride) return importPhotosOverride(args);
    return { imported: [], errors: [] };
  }
  if (name === 'apply_edits') {
    if (applyEditsOverride) return applyEditsOverride(args);
    const photo = appState.photos.find((item) => item.id === args.id);
    if (!photo || photo.revision !== args.expectedRevision) {
      throw new Error('CONFLICT');
    }
    photo.recipe = { ...photo.recipe, ...args.patch };
    photo.revision++;
    onChangeListener?.();
    return [{ id: photo.id, revision: photo.revision }];
  }
  if (name === 'export_photos') return {
    id: 'job-1', status: 'queued', total: args.ids.length, done: 0,
    outputs: [], errors: [], createdAt: '2026-10-01T00:00:00.000Z',
  };
  throw new Error(`Unexpected command: ${name}`);
});
const api: DesktopAPI = {
  platform: 'darwin',
  command,
  chooseImport: vi.fn(async () => []),
  chooseDirectory: vi.fn(async () => null),
  chooseRelink: vi.fn(async () => null),
  preview: vi.fn(async () => ''),
  assetUrl: (id, revision) => `lumaflux://asset/${id}?revision=${revision}`,
  pathsForFiles: () => [],
  onChange: vi.fn((callback: () => void) => {
    onChangeListener = callback;
    return vi.fn();
  }),
  onMenuCommand: vi.fn((callback: (command: AppCommand) => void) => {
    menuCommandListener = callback;
    return vi.fn();
  }),
  settings: vi.fn(async () => ({ enabled: false, roots: [], configPath: '', clientConfig: '' })),
  updateSettings: vi.fn(async () => ({ enabled: false, roots: [], configPath: '', clientConfig: '' })),
  takeRecoveryNotice: vi.fn(async () => null),
};
let AppComponent: typeof import('../../../../apps/flux/renderer/App').App;

function makePhoto(id: string, name: string): Photo {
  return {
    id,
    path: `/photos/${name}.jpg`,
    name: `${name}.jpg`,
    folder: '/photos',
    width: 32,
    height: 24,
    format: 'jpeg',
    size: 100,
    metadata: {},
    importedAt: '2026-10-01T00:00:00.000Z',
    modifiedAt: '2026-10-01T00:00:00.000Z',
    rating: 0,
    favorite: false,
    missing: false,
    recipe: neutralRecipe(),
    revision: 0,
    history: [],
    future: [],
  };
}

beforeAll(async () => {
  Object.defineProperty(window, 'lumaflux', { configurable: true, value: api });
  ({ App: AppComponent } = await import('../../../../apps/flux/renderer/App'));
});

afterEach(() => {
  cleanup();
  command.mockClear();
  getAppStateOverride = undefined;
  applyEditsOverride = undefined;
  updatePhotosMetadataOverride = undefined;
  importPhotosOverride = undefined;
  restorePhotosOverride = undefined;
  setSelectionOverride = undefined;
  onChangeListener = undefined;
  menuCommandListener = undefined;
  removedPhotos = [];
  removedBatchesOverride = [];
  vi.mocked(api.chooseImport).mockClear();
});

function renderApp() {
  return render(
    <OverlayStackProvider>
      <ConfirmProvider>
        <AppComponent />
      </ConfirmProvider>
    </OverlayStackProvider>,
  );
}

async function chooseMinimumRating(label: string) {
  const trigger = screen.getByRole('combobox', { name: 'Minimum rating' });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const option = await screen.findByRole('option', { name: label });
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 });
  fireEvent.pointerUp(option, { pointerType: 'mouse', button: 0 });
  fireEvent.click(option);
  await waitFor(() => expect(trigger.textContent).toContain(label));
}

describe('Lumaflux photo selection', () => {
  it('shows loading within the app shell until the first snapshot arrives', async () => {
    let finishLoading!: (value: AppState) => void;
    getAppStateOverride = () => new Promise((resolve) => { finishLoading = resolve; });
    renderApp();
    expect(screen.getByText('Lumaflux')).toBeInTheDocument();
    expect(screen.getByText('Loading library…')).toBeInTheDocument();
    expect(screen.queryByText('A little room for your photos.')).not.toBeInTheDocument();
    await act(async () => finishLoading({ photos: [], selection: [], jobs: [], activity: [] }));
    expect(screen.getByText('A little room for your photos.')).toBeInTheDocument();
    expect(screen.queryByText('Loading library…')).not.toBeInTheDocument();
  });

  it('shows library startup recovery instead of empty-library onboarding after a failed read', async () => {
    appState = { photos: [], selection: [], jobs: [], activity: [] };
    getAppStateOverride = async () => { throw new Error('Catalog unavailable'); };
    renderApp();
    await screen.findByText('Catalog unavailable');

    expect(screen.queryByText('A little room for your photos.')).not.toBeInTheDocument();
    expect(screen.queryByText('Opening library…')).not.toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Retry library' });
    appState = { photos: [makePhoto('recovered', 'Recovered')], selection: [], jobs: [], activity: [] };
    getAppStateOverride = undefined;
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Select Recovered.jpg' })).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
  });

  it('ignores an obsolete refresh failure after a newer catalog snapshot succeeds', async () => {
    appState = { photos: [], selection: [], jobs: [], activity: [] };
    let rejectOld!: (reason: unknown) => void;
    const older = new Promise<AppState>((_resolve, reject) => { rejectOld = reject; });
    const fresh = { photos: [makePhoto('newer', 'Newer')], selection: [], jobs: [], activity: [] };
    let requests = 0;
    getAppStateOverride = () => ++requests === 1 ? older : Promise.resolve(fresh);
    renderApp();
    await waitFor(() => expect(requests).toBe(1));
    act(() => onChangeListener?.());
    await screen.findByRole('button', { name: 'Select Newer.jpg' });
    await act(async () => rejectOld(new Error('Obsolete catalog failure')));

    expect(screen.queryByText('Obsolete catalog failure')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select Newer.jpg' })).toBeInTheDocument();
  });

  it('keeps loaded photos and filters usable while recovering a refresh failure', async () => {
    appState = { photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')], selection: [], jobs: [], activity: [] };
    renderApp();
    const search = await screen.findByRole('searchbox', { name: 'Search photos' });
    fireEvent.change(search, { target: { value: 'Two' } });
    getAppStateOverride = async () => { throw new Error('Refresh unavailable'); };
    act(() => onChangeListener?.());
    await screen.findByText('Refresh unavailable');
    expect(screen.getByRole('button', { name: 'Select Two.jpg' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select One.jpg' })).not.toBeInTheDocument();
    expect(search).toHaveValue('Two');
    expect(screen.getByText('Ready')).toBeInTheDocument();

    getAppStateOverride = undefined;
    fireEvent.click(screen.getByRole('button', { name: 'Retry library' }));
    await waitFor(() => expect(screen.queryByText('Refresh unavailable')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Select Two.jpg' })).toBeInTheDocument();
    expect(search).toHaveValue('Two');
  });

  it('retains newer selection intent when an older failed selection recovery finishes late', async () => {
    appState = {
      photos: [makePhoto('one', 'Alpha'), makePhoto('two', 'Bravo'), makePhoto('three', 'Charlie')],
      selection: ['one'], jobs: [], activity: [],
    };
    let finishRecovery!: (value: AppState) => void;
    const oldRecovery = new Promise<AppState>((resolve) => { finishRecovery = resolve; });
    let reads = 0;
    getAppStateOverride = async () => ++reads === 2 ? oldRecovery : structuredClone(appState);
    let selections = 0;
    setSelectionOverride = async ({ ids }) => {
      if (++selections === 1) throw new Error('Selection rejected');
      appState.selection = [...ids];
      onChangeListener?.();
    };
    renderApp();
    const one = await screen.findByRole('button', { name: 'Select Alpha.jpg' });
    fireEvent.click(screen.getByRole('button', { name: 'Select Bravo.jpg' }));
    // A selection command no longer refreshes the catalog; only the failure recovery reads.
    await waitFor(() => expect(reads).toBe(2));
    const obsolete = structuredClone(appState);
    fireEvent.click(screen.getByRole('button', { name: 'Select Charlie.jpg' }), { ctrlKey: true });
    await waitFor(() => expect(appState.selection).toEqual(['two', 'three']));
    await waitFor(() => expect(reads).toBe(3));
    await act(async () => finishRecovery(obsolete));
    fireEvent.click(one, { ctrlKey: true });
    await waitFor(() => expect(appState.selection).toEqual(['one', 'two', 'three']));
    expect(command.mock.calls.filter(([name]) => name === 'set_selection').at(-1)).toEqual([
      'set_selection', { ids: ['one', 'two', 'three'] },
    ]);
  });

  it('applies a selection click locally without re-reading the whole catalog', async () => {
    appState = {
      photos: [makePhoto('one', 'Alpha'), makePhoto('two', 'Bravo')],
      selection: [], jobs: [], activity: [],
    };
    renderApp();
    await screen.findByRole('button', { name: 'Select Alpha.jpg' });
    const reads = () => command.mock.calls.filter(([name]) => name === 'get_app_delta').length;
    const before = reads();
    // Main does not echo UI-sourced selection changes.
    setSelectionOverride = async ({ ids }) => { appState.selection = [...ids]; };
    fireEvent.click(screen.getByRole('button', { name: 'Select Bravo.jpg' }));
    await waitFor(() => expect(appState.selection).toEqual(['two']));
    expect(screen.getByRole('button', { name: 'Select Bravo.jpg' })).toHaveAttribute('aria-pressed', 'true');
    expect(reads()).toBe(before);
  });

  it('keeps keyboard adjustment focus through pending commits and uses the refreshed revision', async () => {
    appState = {
      photos: [makePhoto('one', 'One')],
      selection: ['one'],
      jobs: [],
      activity: [],
    };
    const pendingEdits: Array<() => void> = [];
    applyEditsOverride = (args) => new Promise((resolve) => {
      pendingEdits.push(() => {
        const photo = appState.photos.find((item) => item.id === args.id)!;
        photo.recipe = { ...photo.recipe, ...args.patch };
        photo.revision++;
        resolve([{ id: photo.id, revision: photo.revision }]);
      });
    });
    renderApp();
    fireEvent.doubleClick(await screen.findByRole('button', { name: 'Select One.jpg' }));
    const exposure = await screen.findByRole('slider', { name: 'Exposure' });
    act(() => exposure.focus());

    fireEvent.keyDown(exposure, { key: 'ArrowRight' });
    await waitFor(() => expect(pendingEdits).toHaveLength(1));
    expect(command).toHaveBeenCalledWith('apply_edits', {
      id: 'one', expectedRevision: 0, patch: { exposure: 0.05 },
    });
    expect(screen.getByText('Working…')).toBeTruthy();
    expect(exposure).toHaveFocus();
    expect(exposure).not.toBeDisabled();
    expect(exposure.closest('[aria-disabled="true"]')).toBeTruthy();
    fireEvent.keyDown(exposure, { key: 'ArrowRight' });
    expect(pendingEdits).toHaveLength(1);

    await act(async () => pendingEdits.shift()!());
    await waitFor(() => expect(exposure.closest('[aria-disabled="true"]')).toBeNull());
    expect(exposure).toHaveAttribute('aria-valuenow', '0.05');
    expect(exposure).toHaveFocus();
    fireEvent.keyDown(exposure, { key: 'ArrowRight' });
    await waitFor(() => expect(pendingEdits).toHaveLength(1));
    expect(command).toHaveBeenLastCalledWith('apply_edits', {
      id: 'one', expectedRevision: 1, patch: { exposure: 0.1 },
    });

    await act(async () => pendingEdits.shift()!());
    await waitFor(() => expect(exposure.closest('[aria-disabled="true"]')).toBeNull());
    expect(exposure).toHaveAttribute('aria-valuenow', '0.1');
    expect(exposure).toHaveFocus();
    expect(appState.photos[0].recipe.exposure).toBe(0.1);
    expect(appState.photos[0].revision).toBe(2);
  });

  it('does not move focus or apply the pending adjustment to a newly selected photo', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')],
      selection: ['one'],
      jobs: [],
      activity: [],
    };
    let finishEdit!: () => void;
    applyEditsOverride = (args) => new Promise((resolve) => {
      finishEdit = () => {
        const photo = appState.photos.find((item) => item.id === args.id)!;
        photo.recipe = { ...photo.recipe, ...args.patch };
        photo.revision++;
        resolve([{ id: photo.id, revision: photo.revision }]);
      };
    });
    renderApp();
    fireEvent.doubleClick(await screen.findByRole('button', { name: 'Select One.jpg' }));
    const exposure = await screen.findByRole('slider', { name: 'Exposure' });
    act(() => exposure.focus());
    fireEvent.keyDown(exposure, { key: 'ArrowRight' });
    await waitFor(() => expect(finishEdit).toBeTypeOf('function'));

    const secondPhoto = screen.getByRole('button', { name: 'Two.jpg' });
    act(() => secondPhoto.focus());
    fireEvent.click(secondPhoto);
    await waitFor(() => expect(appState.selection).toEqual(['two']));
    expect(exposure).toHaveAttribute('aria-valuenow', '0');
    fireEvent.keyDown(exposure, { key: 'ArrowRight' });
    expect(command.mock.calls.filter(([name]) => name === 'apply_edits')).toHaveLength(1);

    await act(async () => finishEdit());
    await waitFor(() => expect(exposure.closest('[aria-disabled="true"]')).toBeNull());
    expect(secondPhoto).toHaveFocus();
    expect(exposure).not.toHaveFocus();
    expect(appState.photos.find((photo) => photo.id === 'one')!.recipe.exposure).toBe(0.05);
    expect(appState.photos.find((photo) => photo.id === 'two')!.recipe.exposure).toBe(0);
    expect(screen.queryByText('CONFLICT')).toBeNull();
  });

  it('refreshes the full app state once after a local selection mutation', async () => {
    appState = {
      photos: [makePhoto('one', 'One')],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    const one = await screen.findByRole('button', { name: 'Select One.jpg' });
    expect(command.mock.calls.filter(([name]) => name === 'get_app_delta')).toHaveLength(1);

    fireEvent.click(one);
    await waitFor(() => expect(appState.selection).toEqual(['one']));
    await waitFor(() =>
      expect(command.mock.calls.filter(([name]) => name === 'get_app_delta')).toHaveLength(2),
    );
  });

  it('keeps the workspace busy until overlapping import and metadata work both finish', async () => {
    appState = {
      photos: [makePhoto('one', 'One')],
      selection: ['one'],
      jobs: [],
      activity: [],
    };
    let resolvePicker!: (paths: string[]) => void;
    const pickerResult = new Promise<string[]>((resolve) => {
      resolvePicker = resolve;
    });
    vi.mocked(api.chooseImport).mockReturnValueOnce(pickerResult);

    let resolveMetadata!: () => void;
    const metadataResult = new Promise<void>((resolve) => {
      resolveMetadata = resolve;
    });
    updatePhotosMetadataOverride = async ({ ids, ...metadata }) => {
      await metadataResult;
      for (const id of ids) {
        const photo = appState.photos.find((item) => item.id === id);
        if (photo) Object.assign(photo, metadata);
      }
      return ids;
    };

    renderApp();
    const importButton = await screen.findByRole('button', { name: 'Import photos' });
    const photoButton = await screen.findByRole('button', { name: 'Select One.jpg' });
    fireEvent.click(importButton);
    fireEvent.keyDown(photoButton, { key: 'f' });
    expect(screen.getByText('Working…')).toBeTruthy();

    resolvePicker([]);
    await waitFor(() => expect(api.chooseImport).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Working…')).toBeTruthy();

    resolveMetadata();
    await waitFor(() => expect(screen.getByText('Ready')).toBeTruthy());
    expect(appState.photos[0].favorite).toBe(true);
  });

  it('ignores a repeated favorite shortcut while the first metadata update is pending', async () => {
    appState = {
      photos: [makePhoto('one', 'One')],
      selection: ['one'],
      jobs: [],
      activity: [],
    };
    let resolveMetadata!: () => void;
    const metadataResult = new Promise<void>((resolve) => {
      resolveMetadata = resolve;
    });
    updatePhotosMetadataOverride = async ({ ids, ...metadata }) => {
      await metadataResult;
      for (const id of ids) {
        const photo = appState.photos.find((item) => item.id === id);
        if (photo) Object.assign(photo, metadata);
      }
      return ids;
    };
    renderApp();
    const one = await screen.findByRole('button', { name: 'Select One.jpg' });

    fireEvent.keyDown(one, { key: 'f' });
    fireEvent.keyDown(one, { key: 'f' });
    expect(command.mock.calls.filter(([name]) => name === 'update_photos_metadata')).toHaveLength(1);

    resolveMetadata();
    await waitFor(() => expect(appState.photos[0].favorite).toBe(true));
  });

  it('applies favorite and rating shortcuts to visible selection when a photo tile is focused', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')],
      selection: ['one', 'two'],
      jobs: [],
      activity: [],
    };
    renderApp();
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search photos' }), {
      target: { value: 'Two' },
    });
    const two = await screen.findByRole('button', { name: 'Select Two.jpg' });

    fireEvent.keyDown(two, { key: 'f' });
    await waitFor(() =>
      expect(command).toHaveBeenCalledWith('update_photos_metadata', {
        ids: ['two'],
        favorite: true,
      }),
    );
    expect(appState.photos.find((photo) => photo.id === 'two')?.favorite).toBe(true);

    fireEvent.keyDown(two, { key: '4' });
    await waitFor(() =>
      expect(command).toHaveBeenCalledWith('update_photos_metadata', {
        ids: ['two'],
        rating: 4,
      }),
    );
    expect(appState.photos.find((photo) => photo.id === 'two')?.rating).toBe(4);
  });

  it('navigates photos with arrows while a filmstrip thumbnail has focus', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    const one = await screen.findByRole('button', { name: 'Select One.jpg' });
    fireEvent.click(one);
    await waitFor(() => expect(appState.selection).toEqual(['one']));
    fireEvent.doubleClick(one);
    const filmstripOne = await screen.findByRole('button', { name: 'One.jpg' });

    fireEvent.keyDown(filmstripOne, { key: 'ArrowRight' });
    await waitFor(() => expect(appState.selection).toEqual(['two']));
  });

  it('allows only one file or folder picker while an import chooser is open', async () => {
    appState = {
      photos: [makePhoto('one', 'One')],
      selection: [],
      jobs: [],
      activity: [],
    };
    let resolvePicker!: (paths: string[]) => void;
    const pickerResult = new Promise<string[]>((resolve) => {
      resolvePicker = resolve;
    });
    vi.mocked(api.chooseImport).mockReturnValueOnce(pickerResult);
    renderApp();

    const importButton = await screen.findByRole('button', { name: 'Import photos' });
    fireEvent.click(importButton);
    await waitFor(() => expect(api.chooseImport).toHaveBeenCalledTimes(1));

    fireEvent.click(importButton);
    menuCommandListener?.('import-folder');
    expect(api.chooseImport).toHaveBeenCalledTimes(1);

    resolvePicker([]);
    await waitFor(() => expect(importButton).toBeEnabled());
  });

  it('clears search and rating filters after importing photos successfully', async () => {
    const existing = makePhoto('existing', 'Existing');
    existing.rating = 5;
    appState = {
      photos: [existing],
      selection: [],
      jobs: [],
      activity: [],
    };
    vi.mocked(api.chooseImport).mockResolvedValueOnce(['/photos/Existing-New.jpg']);
    importPhotosOverride = async () => {
      appState.photos.push(makePhoto('new', 'Existing New'));
      return { imported: ['new'], errors: [] };
    };
    renderApp();

    const search = await screen.findByRole('searchbox', { name: 'Search photos' });
    fireEvent.change(search, { target: { value: 'Existing' } });
    await chooseMinimumRating('3+ stars');
    expect(await screen.findByRole('button', { name: 'Select Existing.jpg' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Select Existing New.jpg' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Import photos' }));

    expect(await screen.findByRole('button', { name: 'Select Existing New.jpg' })).toBeTruthy();
    await waitFor(() => expect(search).toHaveValue(''));
    expect(screen.getByRole('combobox', { name: 'Minimum rating' }).textContent).toContain('All ratings');
  });

  it('preserves search and rating filters when import is canceled or imports only duplicates', async () => {
    const existing = makePhoto('existing', 'Existing');
    existing.rating = 5;
    appState = {
      photos: [existing],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    const search = await screen.findByRole('searchbox', { name: 'Search photos' });
    fireEvent.change(search, { target: { value: 'Existing' } });
    await chooseMinimumRating('3+ stars');

    fireEvent.click(screen.getByRole('button', { name: 'Import photos' }));
    await waitFor(() => expect(api.chooseImport).toHaveBeenCalledTimes(1));
    expect(command.mock.calls.some(([name]) => name === 'import_photos')).toBe(false);
    expect(search).toHaveValue('Existing');
    expect(screen.getByRole('combobox', { name: 'Minimum rating' }).textContent).toContain('3+ stars');

    vi.mocked(api.chooseImport).mockResolvedValueOnce(['/photos/Existing.jpg']);
    importPhotosOverride = async () => ({ imported: [], errors: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Import photos' }));

    await waitFor(() => expect(command.mock.calls.filter(([name]) => name === 'import_photos')).toHaveLength(1));
    expect(search).toHaveValue('Existing');
    expect(screen.getByRole('combobox', { name: 'Minimum rating' }).textContent).toContain('3+ stars');
    expect(screen.getByRole('button', { name: 'Select Existing.jpg' })).toBeTruthy();
  });

  it('keeps the newest app-state refresh when overlapping responses arrive out of order', async () => {
    appState = {
      photos: [],
      selection: [],
      jobs: [],
      activity: [],
    };
    let resolveOld!: (value: AppState) => void;
    let resolveNew!: (value: AppState) => void;
    const oldRequest = new Promise<AppState>((resolve) => {
      resolveOld = resolve;
    });
    const newRequest = new Promise<AppState>((resolve) => {
      resolveNew = resolve;
    });
    let request = 0;
    getAppStateOverride = () => (++request === 1 ? oldRequest : newRequest);

    renderApp();
    await waitFor(() => expect(request).toBe(1));
    onChangeListener?.();
    await waitFor(() => expect(request).toBe(2));

    resolveNew({
      photos: [makePhoto('newer', 'Newer')],
      selection: [],
      jobs: [],
      activity: [],
    });
    expect(await screen.findByRole('button', { name: 'Select Newer.jpg' })).toBeTruthy();

    resolveOld({
      photos: [makePhoto('older', 'Older')],
      selection: [],
      jobs: [],
      activity: [],
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Select Older.jpg' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Select Newer.jpg' })).toBeTruthy();
  });

  it('exports the exact selection captured when the dialog opened', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Select One.jpg' }));
    await waitFor(() => expect(appState.selection).toEqual(['one']));

    fireEvent.click(screen.getByRole('button', { name: 'Export (1)' }));
    expect(await screen.findByRole('heading', { name: 'Export 1 photo' })).toBeTruthy();

    appState.selection = ['one', 'two'];
    onChangeListener?.();
    await waitFor(() => expect(document.body.textContent).toContain('Export (2)'));
    expect(await screen.findByRole('heading', { name: 'Export 1 photo' })).toBeTruthy();

    vi.mocked(api.chooseDirectory).mockResolvedValueOnce('/exports');
    fireEvent.click(screen.getByRole('button', { name: 'Choose export folder' }));
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Export destination' })).toHaveValue('/exports'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Export photos' }));

    await waitFor(() =>
      expect(command.mock.calls.filter(([name]) => name === 'export_photos')).toEqual([
        ['export_photos', expect.objectContaining({ ids: ['one'] })],
      ]),
    );
  });

  it('supports toggle and range selection without switching the active photo, then removes the group once', async () => {
    appState = {
      photos: [makePhoto('one', 'Alpha'), makePhoto('two', 'Bravo'), makePhoto('three', 'Charlie')],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    const one = await screen.findByRole('button', { name: 'Select Alpha.jpg' });
    const two = screen.getByRole('button', { name: 'Select Bravo.jpg' });
    const three = screen.getByRole('button', { name: 'Select Charlie.jpg' });

    fireEvent.click(three);
    await waitFor(() => expect(appState.selection).toEqual(['three']));
    fireEvent.click(one, { ctrlKey: true });
    await waitFor(() => expect(appState.selection).toEqual(['one', 'three']));
    expect(three.closest('[data-photo-id]')).toHaveAttribute('data-active');

    fireEvent.click(two, { shiftKey: true });
    await waitFor(() => expect(appState.selection).toEqual(['one', 'two']));
    expect(one.closest('[data-photo-id]')?.querySelector('button[aria-pressed]')).toHaveAttribute('aria-pressed', 'true');
    expect(two.closest('[data-photo-id]')?.querySelector('button[aria-pressed]')).toHaveAttribute('aria-pressed', 'true');
    expect(three.closest('[data-photo-id]')).toHaveAttribute('data-active');

    fireEvent.keyDown(two, { key: 'f' });
    await waitFor(() =>
      expect(command).toHaveBeenCalledWith('update_photos_metadata', {
        ids: ['one', 'two'],
        favorite: true,
      }),
    );
    expect(appState.photos.filter((photo) => photo.id !== 'three').every((photo) => photo.favorite)).toBe(true);
    expect(appState.photos.find((photo) => photo.id === 'three')?.favorite).toBe(false);

    fireEvent.keyDown(two, { key: 'Delete' });
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Original files on disk are not deleted/)).not.toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove from library' }));

    await waitFor(() => expect(command.mock.calls.some(([name]) => name === 'remove_photos_from_library')).toBe(true));
    expect(command.mock.calls.filter(([name]) => name === 'remove_photos_from_library')).toEqual([
      ['remove_photos_from_library', { ids: ['one', 'two'] }],
    ]);
    await waitFor(() => expect(appState.photos.map((photo) => photo.id)).toEqual(['three']));
    expect(three.closest('[data-photo-id]')).toHaveAttribute('data-active');
    expect(command.mock.calls.some(([name]) => name === 'apply_edits')).toBe(false);
  });

  it('rates and favourites from the tile controls without selecting the tile', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    await screen.findByRole('button', { name: 'Select One.jpg' });

    const group = screen.getByRole('radiogroup', { name: 'Rating for One.jpg' });
    fireEvent.click(within(group).getByRole('radio', { name: '4 stars' }));
    await waitFor(() =>
      expect(command).toHaveBeenCalledWith('update_photos_metadata', { ids: ['one'], rating: 4 }),
    );
    await waitFor(() => expect(appState.photos[0].rating).toBe(4));

    fireEvent.click(screen.getByRole('button', { name: 'Favorite One.jpg' }));
    await waitFor(() =>
      expect(command).toHaveBeenCalledWith('update_photos_metadata', { ids: ['one'], favorite: true }),
    );
    expect(await screen.findByRole('button', { name: 'Favorite One.jpg', pressed: true })).not.toBeNull();
    expect(appState.selection).toEqual([]);
  });

  it('keeps arrow keys inside a rating group from navigating photos', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')],
      selection: ['one'],
      jobs: [],
      activity: [],
    };
    renderApp();
    await screen.findByRole('button', { name: 'Select One.jpg' });
    const group = screen.getByRole('radiogroup', { name: 'Rating for One.jpg' });

    fireEvent.keyDown(within(group).getByRole('radio', { name: '1 star' }), { key: 'ArrowRight' });
    expect(appState.selection).toEqual(['one']);
    expect(command.mock.calls.some(([name]) => name === 'set_selection')).toBe(false);
  });

  it('removes the focused photo with Delete from the grid', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    const two = await screen.findByRole('button', { name: 'Select Two.jpg' });
    fireEvent.keyDown(two, { key: 'Delete' });
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove from library' }));
    await waitFor(() => expect(appState.photos.map((photo) => photo.id)).toEqual(['one']));
  });

  it('shows a dismissible status notice after the catalog was restored from backup', async () => {
    vi.mocked(api.takeRecoveryNotice).mockResolvedValueOnce({ damagedPath: '/data/catalog.json.damaged-1' });
    appState = { photos: [makePhoto('one', 'One')], selection: [], jobs: [], activity: [] };
    renderApp();
    const notice = (await screen.findByText(/Catalog restored from backup/)).closest('[role="status"]') as HTMLElement;
    expect(notice).not.toBeNull();
    expect(notice).toHaveTextContent('/data/catalog.json.damaged-1');
    expect(screen.getByRole('button', { name: 'Select One.jpg' })).toBeEnabled();
    fireEvent.click(within(notice).getByRole('button', { name: /dismiss/i }));
    await waitFor(() => expect(screen.queryByText(/Catalog restored from backup/)).toBeNull());
  });

  it('handles Select All and Escape inside the focused photo collection', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    const one = await screen.findByRole('button', { name: 'Select One.jpg' });

    fireEvent.keyDown(one, { key: 'a', ctrlKey: true });
    await waitFor(() => expect(appState.selection).toEqual(['one', 'two']));

    fireEvent.keyDown(one, { key: 'Escape' });
    await waitFor(() => expect(appState.selection).toEqual([]));
  });

  it('preserves hidden selections across filters and removes them with one visible collection action', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two'), makePhoto('three', 'Three')],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    const one = await screen.findByRole('button', { name: 'Select One.jpg' });
    const two = screen.getByRole('button', { name: 'Select Two.jpg' });

    fireEvent.click(one);
    await waitFor(() => expect(appState.selection).toEqual(['one']));
    fireEvent.click(two, { ctrlKey: true });
    await waitFor(() => expect(appState.selection).toEqual(['one', 'two']));

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search photos' }), { target: { value: 'Two' } });
    expect(await screen.findByRole('button', { name: 'Select Two.jpg' })).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Select One.jpg' })).toBeNull();
    await waitFor(() => expect(screen.getByText(/2 selected/)).not.toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Remove from library' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Remove 2 photos/)).not.toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove from library' }));

    await waitFor(() => expect(appState.photos.map((photo) => photo.id)).toEqual(['three']));
    expect(command.mock.calls.filter(([name]) => name === 'remove_photos_from_library')).toEqual([
      ['remove_photos_from_library', { ids: ['two', 'one'] }],
    ]);
  });

  it('offers Undo after removing from the library and restores the photos', async () => {
    appState = { photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')], selection: ['one'], jobs: [], activity: [] };
    renderApp();
    await screen.findByRole('button', { name: 'Select One.jpg' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove from library' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove from library' }));
    await waitFor(() => expect(appState.photos.map((photo) => photo.id)).toEqual(['two']));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(command).toHaveBeenCalledWith('restore_photos_to_library', { ids: ['one'] }));
    await waitFor(() => expect(appState.photos.map((photo) => photo.id).sort()).toEqual(['one', 'two']));
  });

  it('makes the grid one tab stop and opens the photo in the editor with Enter', async () => {
    appState = {
      photos: [makePhoto('one', 'One'), makePhoto('two', 'Two'), makePhoto('three', 'Three')],
      selection: [],
      jobs: [],
      activity: [],
    };
    renderApp();
    const grid = await screen.findByRole('group', { name: 'Photo grid' });
    const tabStops = () =>
      [...grid.querySelectorAll<HTMLElement>('button, [role="radio"]')].filter((el) => el.tabIndex >= 0);
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toHaveAccessibleName('Select One.jpg');

    fireEvent.click(screen.getByRole('button', { name: 'Select Two.jpg' }));
    await waitFor(() => expect(tabStops()[0]).toHaveAccessibleName('Select Two.jpg'));
    expect(tabStops()).toHaveLength(1);

    fireEvent.keyDown(screen.getByRole('button', { name: 'Select Two.jpg' }), { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Filmstrip' })).toBeTruthy());
  });

  describe('library undo, notices and recently removed', () => {
    const menu = (command: AppCommand) => act(() => menuCommandListener?.(command));

    it('undoes a removal with the Undo shortcut and says so in the confirmation', async () => {
      appState = { photos: [makePhoto('one', 'One'), makePhoto('two', 'Two')], selection: ['one'], jobs: [], activity: [] };
      renderApp();
      await screen.findByRole('button', { name: 'Select One.jpg' });
      fireEvent.click(screen.getByRole('button', { name: 'Remove from library' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText(/Undo with ⌘Z, or restore them from Recently removed for 30 days/)).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove from library' }));
      await waitFor(() => expect(appState.photos.map((photo) => photo.id)).toEqual(['two']));
      expect(await screen.findByText(/Undo with ⌘Z/)).toBeInTheDocument();
      menu('undo');
      await waitFor(() => expect(command).toHaveBeenCalledWith('restore_photos_to_library', { ids: ['one'] }));
      await waitFor(() => expect(appState.photos.map((photo) => photo.id).sort()).toEqual(['one', 'two']));
      // The toast offer is gone once the removal is undone.
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
    });

    it('keeps a removal on the Undo stack when restoring it fails', async () => {
      appState = { photos: [makePhoto('one', 'One')], selection: ['one'], jobs: [], activity: [] };
      renderApp();
      await screen.findByRole('button', { name: 'Select One.jpg' });
      fireEvent.click(screen.getByRole('button', { name: 'Remove from library' }));
      const confirm = within(await screen.findByRole('alertdialog'));
      fireEvent.click(confirm.getByRole('button', { name: 'Remove from library' }));
      await waitFor(() => expect(appState.photos).toHaveLength(0));

      restorePhotosOverride = async () => { throw new Error('Restore failed'); };
      menu('undo');
      await screen.findByText('Restore failed');
      restorePhotosOverride = undefined;
      menu('undo');
      await waitFor(() => expect(appState.photos.map((photo) => photo.id)).toEqual(['one']));
      expect(command.mock.calls.filter(([name]) => name === 'restore_photos_to_library')).toHaveLength(2);
    });

    it('undoes rating and favourite changes newest first, then falls back to edit history', async () => {
      const one = makePhoto('one', 'One');
      one.rating = 2;
      appState = { photos: [one, makePhoto('two', 'Two')], selection: ['one'], jobs: [], activity: [] };
      renderApp();
      fireEvent.click(await screen.findByRole('button', { name: 'Select One.jpg' }));
      menu('rate-4');
      await waitFor(() => expect(appState.photos[0]!.rating).toBe(4));
      menu('favorite');
      await waitFor(() => expect(appState.photos[0]!.favorite).toBe(true));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Favorite One.jpg' })).toHaveAttribute('aria-pressed', 'true'));

      menu('undo');
      await waitFor(() => expect(appState.photos[0]!.favorite).toBe(false));
      expect(appState.photos[0]!.rating).toBe(4);
      menu('undo');
      await waitFor(() => expect(appState.photos[0]!.rating).toBe(2));
      expect(command).toHaveBeenCalledWith('update_photos_metadata', { ids: ['one'], rating: 2 });

      // Nothing left on the library stack: Undo is the active photo's edit history again.
      command.mockClear();
      menu('undo');
      await waitFor(() => expect(command.mock.calls.some(([name]) => name === 'undo')).toBe(true));
    });

    it('shows import results as a self-dismissing toast that leaves selection alone and focuses the first new photo', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const existing = makePhoto('existing', 'Existing');
        appState = { photos: [existing], selection: ['existing'], jobs: [], activity: [] };
        vi.mocked(api.chooseImport).mockResolvedValueOnce(['/photos/Zed.jpg']);
        importPhotosOverride = async () => {
          appState.photos.push(makePhoto('zed', 'Zed'));
          return { imported: ['zed'], errors: [] };
        };
        renderApp();
        await screen.findByRole('button', { name: 'Select Existing.jpg' });
        fireEvent.click(screen.getByRole('button', { name: 'Import photos' }));
        const toastText = await screen.findByText('1 photo(s) imported.');
        const region = toastText.closest('section[aria-label="Notifications"]');
        expect(region).not.toBeNull();
        // The old fixed banner is gone: the notice lives only in the toast region.
        expect(document.querySelectorAll('.pointer-events-none.fixed.bottom-10')).toHaveLength(0);
        // Selection is untouched; the new photo is active and focused.
        expect(command.mock.calls.filter(([name]) => name === 'set_selection')).toHaveLength(0);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Select Zed.jpg' })).toHaveFocus());
        expect(appState.selection).toEqual(['existing']);

        act(() => { vi.advanceTimersByTime(5_500); });
        await waitFor(() => expect(screen.queryByText('1 photo(s) imported.')).toBeNull());
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps tab order equal to visual order: header, sidebar, library toolbar, then the grid', async () => {
      appState = { photos: [makePhoto('one', 'One')], selection: [], jobs: [], activity: [] };
      renderApp();
      await screen.findByRole('button', { name: 'Select One.jpg' });
      const header = screen.getByRole('button', { name: 'Agents' });
      const sidebar = screen.getByRole('navigation', { name: 'Library' });
      const search = screen.getByRole('searchbox', { name: 'Search photos' });
      const grid = screen.getByRole('group', { name: 'Photo grid' });
      const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(before(header, sidebar)).toBe(true);
      expect(before(sidebar, search)).toBe(true);
      expect(before(search, grid)).toBe(true);
    });

    it('lifts the toast region above the selection bar in the Library', async () => {
      appState = { photos: [makePhoto('one', 'One')], selection: ['one'], jobs: [], activity: [] };
      renderApp();
      await screen.findByRole('button', { name: 'Select One.jpg' });
      const region = document.querySelector('section[aria-label="Notifications"]')!;
      expect(region.className).toContain('bottom-[5rem]');
      expect(region.className).not.toMatch(/(^| )bottom-4( |$)/);
    });

    it('lists a removal batch that survived a restart and restores its photos', async () => {
      appState = { photos: [makePhoto('two', 'Two')], selection: [], jobs: [], activity: [] };
      removedPhotos = [makePhoto('one', 'One'), makePhoto('gone', 'Gone')];
      removedBatchesOverride = [
        { id: 'batch-1', removedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), photoIds: ['one', 'gone'], names: ['One.jpg', 'Gone.jpg'] },
      ];
      let finishRestore!: (ids: string[]) => void;
      restorePhotosOverride = async ({ ids }) => {
        const restored = await new Promise<string[]>((resolve) => { finishRestore = resolve; });
        appState.photos = [...appState.photos, ...removedPhotos.filter((photo) => ids.includes(photo.id))];
        onChangeListener?.();
        return restored;
      };
      renderApp();
      await screen.findByRole('button', { name: 'Select Two.jpg' }, { timeout: 5000 });
      fireEvent.click(await screen.findByRole('button', { name: 'Recently removed (1)' }));
      const dialog = await screen.findByRole('dialog', { name: 'Recently removed' });
      expect(within(dialog).getByText(/One\.jpg, Gone\.jpg · 2 days ago/)).toBeInTheDocument();
      const restore = within(dialog).getByRole('button', { name: /Restore 2 photos/ });
      expect(restore.tabIndex).toBe(0);
      expect(restore.parentElement?.className).not.toContain('opacity-0');
      restore.focus();
      expect(restore).toHaveFocus();
      fireEvent.click(restore);
      await waitFor(() => expect(restore).toBeDisabled());
      await act(async () => finishRestore(['one', 'gone']));
      await waitFor(() => expect(command).toHaveBeenCalledWith('restore_photos_to_library', { ids: ['one', 'gone'] }));
      expect(await screen.findByRole('button', { name: 'Select One.jpg' })).toBeInTheDocument();
      expect(await screen.findByRole('button', { name: 'Select Gone.jpg' })).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Recently removed' })).toBeNull());
    });

    it('shows a clear empty state when there are no removal batches', async () => {
      appState = { photos: [makePhoto('one', 'One')], selection: [], jobs: [], activity: [] };
      renderApp();
      await screen.findByRole('button', { name: 'Select One.jpg' });
      fireEvent.click(await screen.findByRole('button', { name: 'Recently removed' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Recently removed' }));
      expect(dialog.getByText('Nothing to restore')).toBeInTheDocument();
    });

    it('keeps the list open and clears busy state when a restore fails', async () => {
      appState = { photos: [makePhoto('two', 'Two')], selection: [], jobs: [], activity: [] };
      removedBatchesOverride = [
        { id: 'batch-1', removedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), photoIds: ['one'], names: ['One.jpg'] },
      ];
      restorePhotosOverride = async () => { throw new Error('Restore failed'); };
      renderApp();
      await screen.findByRole('button', { name: 'Select Two.jpg' });
      fireEvent.click(await screen.findByRole('button', { name: 'Recently removed (1)' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Recently removed' }));
      const restore = dialog.getByRole('button', { name: /Restore 1 photo/ });
      fireEvent.click(restore);
      expect(await screen.findByText('Restore failed')).toBeInTheDocument();
      await waitFor(() => expect(restore).toBeEnabled());
      const openDialog = within(screen.getByRole('dialog', { name: 'Recently removed' }));
      expect(openDialog.getByRole('alert')).toHaveTextContent('Restore failed');
    });
  });
});
