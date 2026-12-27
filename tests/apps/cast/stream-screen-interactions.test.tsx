// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamSource } from '@lumacast/stream-model';

const actions = vi.hoisted(() => ({
    chooseScene: vi.fn(), transitionScene: vi.fn(), addScene: vi.fn(), renameScene: vi.fn(),
    duplicateActiveScene: vi.fn(), deleteScenes: vi.fn(), toggleStudioMode: vi.fn(),
    choosePlaylist: vi.fn(), addPlaylist: vi.fn(), reorderPlaylist: vi.fn(), renamePlaylist: vi.fn(),
    setPlaylistIcon: vi.fn(), duplicatePlaylist: vi.fn(), deletePlaylist: vi.fn(),
    reorderPlaylistScene: vi.fn(), addSceneToPlaylist: vi.fn(), removeSceneFromPlaylist: vi.fn(),
    selectSource: vi.fn(), reuseSource: vi.fn(), renameLibrarySource: vi.fn(), deleteLibrarySource: vi.fn(), openSettings: vi.fn(),
}));

const fixture = vi.hoisted(() => ({
  workbench: null as unknown as ReturnType<typeof makeWorkbench>,
  studio: { ready: true, loadingError: null as string | null, retryLoad: vi.fn() },
  confirm: vi.fn<() => Promise<boolean>>(),
  thumbnail: vi.fn(),
  drop: { isDragActive: false, handlers: {} },
}));

vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(),
  useConfirm: () => fixture.confirm,
}));
vi.mock('@lumacast/stream-studio', async () => {
  const { createElement } = await import('react');
  const tiles = await import('../../../packages/stream-studio/src/library/scene-tile');
  const rename = await import('../../../packages/stream-studio/src/library/inline-rename-input');
  const library = await import('../../../packages/stream-studio/src/library/source-library-model');
  const { sourceIcon } = await import('../../../packages/stream-studio/src/source/source-ui');
  const { MONITOR_LABELS, MONITOR_TONES } = await import('../../../packages/stream-studio/src/shared/monitor-tones');
  const thumbnail = (props: { scene?: { id: string }; sceneId?: string; sourceId?: string }) => {
    fixture.thumbnail(props);
    return createElement('span', { 'data-testid': 'thumbnail' }, props.sourceId ?? props.scene?.id ?? props.sceneId);
  };
  return {
    ...tiles, ...rename, ...library, sourceIcon, MONITOR_LABELS, MONITOR_TONES,
    useWorkbenchContext: () => fixture.workbench,
    streamSourceTarget: () => null,
    useStreamStudio: () => ({ ...fixture.studio, fileDrop: fixture.drop }),
    SceneThumbnail: thumbnail, SourceThumbnail: thumbnail,
    MonitorStage: ({ view }: { view: string }) => createElement('div', { 'data-testid': 'monitor', 'data-view': view,
      'data-stream-preview': view === 'program' ? undefined : fixture.workbench.runtime.project.activeSceneId, tabIndex: 0 }),
    FileDropOverlay: ({ sceneName }: { sceneName: string }) => createElement('div', { role: 'status' }, 'Drop ' + sceneName),
    ChannelAddMenu: () => createElement('button', null, 'Add channel'),
    ChannelList: ({ onOpenSettings }: { onOpenSettings: (page: string) => void }) =>
      createElement('button', { onClick: () => onOpenSettings('channels') }, 'Channel settings'),
    ProgramPicture: () => createElement('div', null, 'Program picture'),
    SceneEditorCanvas: ({ toolbar }: { toolbar: (control: React.ReactNode) => React.ReactNode }) => createElement('section', null, toolbar(null)),
    ConnectedMixerDock: ({ chrome, onOpenSourceProperties }: {
      chrome: (parts: object) => React.ReactNode; onOpenSourceProperties: (id: string) => void;
    }) => chrome({ menuButton: createElement('button', null, 'Mixer menu'),
      body: createElement('div', null,
        createElement('button', { onClick: () => onOpenSourceProperties('source-live') }, 'Open live source'),
        createElement('button', { onClick: () => onOpenSourceProperties('missing') }, 'Open missing source')),
      overlays: null }),
    ConnectedSourcesDock: ({ chrome }: { chrome: (parts: object) => React.ReactNode }) => chrome({
      addMenu: createElement('button', null, 'Add source'), body: createElement('div', null, 'Source layers'),
      properties: createElement('div', null, 'Source properties'), overlays: null,
    }),
  };
});
vi.mock('../../../apps/cast/renderer/components/layout/panel-split/split-panel', async () => {
  const { createElement, Fragment } = await import('react');
  const Panel = ({ children }: { children: React.ReactNode }) => createElement(Fragment, null, children);
  return { SplitPanel: { Panel, Segment: Panel } };
});

import { SceneEditorDialog } from '../../../apps/cast/renderer/screens/stream/scene-editor-dialog';
import { CenterPanel } from '../../../apps/cast/renderer/screens/stream/center-panel';
import { LibraryDrawer } from '../../../apps/cast/renderer/screens/stream/library-drawer';
import { PlaylistsPanel } from '../../../apps/cast/renderer/screens/stream/playlists-panel';
import { RightPanel } from '../../../apps/cast/renderer/screens/stream/right-panel';
import { ScenesPanel } from '../../../apps/cast/renderer/screens/stream/scenes-panel';
import { StreamScreen } from '../../../apps/cast/renderer/screens/stream/page';
import { StreamSourcesProvider, useStreamSources } from '../../../apps/cast/renderer/screens/stream/stream-sources-context';
import { StreamSceneThumbnail, StreamSourceThumbnail } from '../../../apps/cast/renderer/screens/stream/stream-thumbnails';
import { SceneBin } from '../../../apps/cast/renderer/screens/stream/scene-bin';
import { SourceBin } from '../../../apps/cast/renderer/screens/stream/source-bin';
import { hasSceneDragData, readSceneDragData, writeSceneDragData } from '../../../apps/cast/renderer/screens/stream/scene-drag';
import { BinControlsProvider } from '../../../apps/cast/renderer/components/controls/bin-controls';
import { installShortcutPreflight } from '../../../apps/cast/renderer/application/shortcut-preflight';

function makeWorkbench() {
  const project = createDefaultProject('darwin');
  const source: StreamSource = { id: 'source-live', name: 'Blue', kind: 'color', color: '#0000ff',
    visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 100, height: 100 } };
  const previewSource: StreamSource = { ...source, id: 'source-preview', name: 'Red', color: '#ff0000' };
  const scenes = [
    { id: 'live', name: 'Live scene', sources: [source] },
    { id: 'preview', name: 'Preview scene', sources: [previewSource] },
    { id: 'extra', name: 'Extra scene', sources: [] },
  ];
  const updatedProject = { ...project, scenes, activeSceneId: 'preview', liveSceneId: 'live' };
  const activePlaylist = { id: 'one', name: 'First playlist', sceneIds: ['preview'] };
  const playlists = [activePlaylist, { id: 'two', name: 'Second playlist', sceneIds: ['live', 'extra'] }];
  return {
    platform: 'darwin', working: false,
    runtime: { project: updatedProject, runtimeDraftProject: updatedProject, activeScene: scenes[1]!, liveScene: scenes[0]!,
      videoElements: new Map(), imageElements: new Map(), onThumbnailVisibilityChange: vi.fn() },
    features: {
      workspace: { undoAvailable: false, redoAvailable: false, undoLabel: 'Undo', redoLabel: 'Redo', undoSceneEdit: vi.fn(), redoSceneEdit: vi.fn(),
        sceneEdit: null as { sceneId: string; isNew: boolean; changed: boolean } | null, beginSceneEdit: vi.fn(() => true), beginNewScene: vi.fn(() => true), saveSceneEdit: vi.fn(), cancelSceneEdit: vi.fn() },
      scenes: { transition: null, chooseScene: actions.chooseScene, transitionScene: actions.transitionScene,
        addScene: actions.addScene, renameScene: actions.renameScene,
        duplicateActiveScene: actions.duplicateActiveScene, deleteScenes: actions.deleteScenes,
        toggleStudioMode: actions.toggleStudioMode },
      playlists: { activePlaylist, playlists, activePlaylistId: 'one', activeScenes: [scenes[1]!],
        choosePlaylist: actions.choosePlaylist, addPlaylist: actions.addPlaylist,
        reorderPlaylist: actions.reorderPlaylist, renamePlaylist: actions.renamePlaylist,
        setPlaylistIcon: actions.setPlaylistIcon, duplicatePlaylist: actions.duplicatePlaylist,
        deletePlaylist: actions.deletePlaylist, reorderPlaylistScene: actions.reorderPlaylistScene,
        addSceneToPlaylist: actions.addSceneToPlaylist, removeSceneFromPlaylist: actions.removeSceneFromPlaylist },
      program: { canTransition: (id: string) => id !== 'live' },
      sources: { selectedSourceId: 'source-preview', selectSource: actions.selectSource, reuseSource: actions.reuseSource,
        renameLibrarySource: actions.renameLibrarySource, deleteLibrarySource: actions.deleteLibrarySource },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  fixture.workbench = makeWorkbench();
  fixture.studio.ready = true;
  fixture.studio.loadingError = null;
  fixture.drop = { isDragActive: false, handlers: {} };
  fixture.confirm.mockResolvedValue(false);
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe('Stream screen and library', () => {
  it('routes complete page shortcuts only to the visible Stream screen, away from text and overlays', async () => {
    actions.addPlaylist.mockReturnValueOnce('two');
    const screenView = render(<StreamScreen onOpenSettings={actions.openSettings} />);
    const monitor = screen.getByTestId('monitor');
    const press = (key: string, options: KeyboardEventInit) => fireEvent.keyDown(document.activeElement!, { key, ...options });
    press('n', { ctrlKey: true });
    press('n', { metaKey: true, ctrlKey: true });
    press('n', { metaKey: true, shiftKey: true });
    press('n', { metaKey: true, repeat: true });
    press('n', { metaKey: true, isComposing: true });
    const panel = screen.getByLabelText('Stream library');
    panel.focus();
    press('f', { metaKey: true });
    expect(document.activeElement).toBe(within(panel).getByRole('textbox', { name: 'Search' }));
    press('n', { metaKey: true });
    monitor.focus();
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    document.body.append(modal);
    press('n', { metaKey: true });
    modal.remove();
    expect(actions.addScene).not.toHaveBeenCalled();
    press('n', { metaKey: true });
    expect(actions.addScene).toHaveBeenCalledOnce();
    press('P', { metaKey: true, shiftKey: true });
    expect(actions.addPlaylist).toHaveBeenCalledOnce();
    expect(await screen.findByLabelText('Rename playlist Second playlist')).toBe(document.activeElement);
    screenView.unmount();
    press('n', { metaKey: true });
    expect(actions.addScene).toHaveBeenCalledOnce();
  });

  it('uses Control on Windows and drops overlapping shortcuts before they can preview a scene', () => {
    fixture.workbench.platform = 'win32';
    render(<StreamScreen onOpenSettings={actions.openSettings} />);
    const tile = within(screen.getByLabelText('Stream library')).getByRole('button', { name: 'Extra scene' });
    tile.focus();
    fireEvent.keyDown(tile, { key: 'n', metaKey: true });
    expect(actions.addScene).not.toHaveBeenCalled();
    fireEvent.keyDown(tile, { key: 'n', ctrlKey: true });
    expect(actions.addScene).toHaveBeenCalledOnce();
    const uninstall = installShortcutPreflight();
    try {
      const space = { key: ' ', code: 'Space' };
      const create = { key: 'n', code: 'KeyN', ctrlKey: true };
      fireEvent.keyDown(tile, space);
      fireEvent.keyDown(tile, create);
      fireEvent.keyUp(tile, create);
      fireEvent.keyUp(tile, space);
      expect(actions.addScene).toHaveBeenCalledOnce();
      fireEvent.keyDown(tile, space);
      expect(actions.chooseScene).not.toHaveBeenCalled();
      fireEvent.keyUp(tile, space);
      expect(actions.chooseScene).toHaveBeenCalledWith('extra');
    } finally {
      uninstall();
    }
  });

  it('transitions from anywhere on the page, but only Preview to Program and never while typing', () => {
    render(<><StreamScreen onOpenSettings={actions.openSettings} /><input aria-label="Text" />
      <div data-transition-controls=""><input aria-label="Duration" /></div></>);
    const { runtime, features } = fixture.workbench;
    const press = (options: KeyboardEventInit = {}, target: Element = document.activeElement!) =>
      fireEvent.keyDown(target, { key: 'Enter', metaKey: true, ...options });
    press({ shiftKey: true });
    press({ repeat: true });
    press({ isComposing: true });
    press({ ctrlKey: true });
    press({ metaKey: false });
    press({}, screen.getByLabelText('Text'));
    features.scenes.transition = {} as never;
    press();
    features.scenes.transition = null;
    runtime.project.studioMode = false;
    press();
    runtime.project.studioMode = true;
    runtime.project.activeSceneId = 'live';
    press();
    expect(actions.transitionScene).not.toHaveBeenCalled();

    runtime.project.activeSceneId = 'preview';
    // Nothing has focus.
    expect(document.activeElement).toBe(document.body);
    press();
    expect(actions.transitionScene).toHaveBeenCalledTimes(1);
    // Right after clicking a scene, and without choosing it again.
    const scene = screen.getAllByRole('button', { name: 'Extra scene' })[0]!;
    scene.focus();
    expect(press()).toBe(false);
    expect(actions.transitionScene).toHaveBeenCalledTimes(2);
    expect(actions.chooseScene).not.toHaveBeenCalled();
    press({}, screen.getByTestId('monitor'));
    press({}, screen.getByLabelText('Duration'));
    expect(actions.transitionScene).toHaveBeenCalledTimes(4);
  });

  it('navigates and edits the focused playlist or scene without taking it live', async () => {
    const { runtime, features } = fixture.workbench;
    features.playlists.activeScenes.push(runtime.project.scenes[2]!);
    features.playlists.activePlaylist.sceneIds.push('extra');
    render(<><PlaylistsPanel /><ScenesPanel /></>);
    const playlists = screen.getByRole('list', { name: 'Playlists' });
    const second = within(playlists).getByText('Second playlist').closest<HTMLElement>('[role=button]')!;
    playlists.focus();
    fireEvent.keyDown(playlists, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'd', metaKey: true });
    expect(actions.duplicatePlaylist).toHaveBeenCalledWith('two');
    fireEvent.keyDown(second, { key: 'F2' });
    const rename = screen.getByLabelText('Rename playlist Second playlist');
    fireEvent.keyDown(rename, { key: 'd', metaKey: true });
    expect(actions.duplicatePlaylist).toHaveBeenCalledOnce();
    fireEvent.keyDown(rename, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(second));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(within(playlists).getAllByRole('button')[0]);
    const first = screen.getByRole('button', { name: /Preview scene, in Preview/ });
    const extra = screen.getByRole('button', { name: 'Extra scene' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(extra);
    fireEvent.keyDown(extra, { key: 'd', metaKey: true, shiftKey: true });
    fireEvent.keyDown(extra, { key: 'd', metaKey: true, repeat: true });
    expect(actions.duplicateActiveScene).not.toHaveBeenCalled();
    fireEvent.keyDown(extra, { key: 'd', metaKey: true });
    expect(actions.duplicateActiveScene).toHaveBeenCalledWith('extra');
    expect(fireEvent.keyDown(extra, { key: ' ', code: 'Space', metaKey: true })).toBe(false);
    expect(fireEvent.keyDown(extra, { key: 'Enter', metaKey: true })).toBe(false);
    fireEvent.keyDown(extra, { key: 'F2' });
    const field = screen.getByLabelText('Rename scene Extra scene');
    fireEvent.change(field, { target: { value: 'After' } });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    expect(actions.renameScene).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(actions.renameScene).toHaveBeenCalledWith('extra', 'After');
    await waitFor(() => expect(document.activeElement).toBe(extra));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(first);
    expect(actions.chooseScene).not.toHaveBeenCalled();
    expect(actions.choosePlaylist).not.toHaveBeenCalled();
    expect(actions.transitionScene).not.toHaveBeenCalled();
  });

  it.each(['playlist', 'grid', 'list'] as const)('edits the %s scene title without switching live output', (view) => {
    fixture.workbench.runtime.project.studioMode = false;
    render(view === 'playlist' ? <ScenesPanel /> : (
      <BinControlsProvider searchValue="" onSearchChange={vi.fn()} viewMode={view} onViewModeChange={vi.fn()} grid={null}>
        <SceneBin columns={4} />
      </BinControlsProvider>
    ));
    const title = screen.getByText('Preview scene');
    fireEvent.click(title, { detail: 1 });
    fireEvent.click(title, { detail: 2 });
    fireEvent.doubleClick(title);
    const input = screen.getByRole('textbox', { name: 'Rename scene Preview scene' }) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
    fireEvent.doubleClick(input);
    fireEvent.change(input, { target: { value: '  Opening  ' } });
    fireEvent.blur(input);
    expect(actions.renameScene).toHaveBeenCalledExactlyOnceWith('preview', 'Opening');
    expect(actions.chooseScene).not.toHaveBeenCalled();
    expect(actions.transitionScene).not.toHaveBeenCalled();
  });

  it('keeps focus on another control when leaving a scene rename', async () => {
    render(<><ScenesPanel /><button type="button">Outside</button></>);
    const scene = screen.getByRole('button', { name: /Preview scene, in Preview/ });
    const outside = screen.getByRole('button', { name: 'Outside' });
    scene.focus();
    fireEvent.keyDown(scene, { key: 'F2' });
    const field = screen.getByLabelText('Rename scene Preview scene');
    fireEvent.change(field, { target: { value: 'Changed' } });
    await act(async () => outside.focus());
    expect(actions.renameScene).toHaveBeenCalledExactlyOnceWith('preview', 'Changed');
    expect(document.activeElement).toBe(outside);
    scene.focus();
    fireEvent.keyDown(scene, { key: 'F2' });
    fireEvent.keyDown(screen.getByLabelText('Rename scene Preview scene'), { key: 'Escape' });
    outside.focus();
    await Promise.resolve();
    expect(document.activeElement).toBe(outside);
    expect(actions.renameScene).toHaveBeenCalledOnce();
  });

  it('shows startup and failure states with retry before rendering the screen', () => {
    fixture.studio.ready = false;
    const view = render(<StreamScreen onOpenSettings={actions.openSettings} />);
    expect(screen.getByLabelText('Starting Stream')).toBeTruthy();
    fixture.studio.loadingError = 'Permission denied';
    view.rerender(<StreamScreen onOpenSettings={actions.openSettings} />);
    expect(screen.getByText('Permission denied')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fixture.studio.retryLoad).toHaveBeenCalledOnce();
    fixture.studio.ready = true;
    fixture.studio.loadingError = null;
    view.rerender(<StreamScreen onOpenSettings={actions.openSettings} />);
    expect(screen.getByText('Playlists')).toBeTruthy();
    expect(screen.getByText('Scenes')).toBeTruthy();
    expect(screen.getByText('Open live source')).toBeTruthy();
  });

  it('switches monitor views and exposes the scene drop overlay only during a drag', () => {
    fixture.drop.isDragActive = true;
    const view = render(<CenterPanel />);
    expect(screen.getByTestId('monitor').dataset.view).toBe('studio');
    expect(screen.getByRole('status').textContent).toBe('Drop Preview scene');
    const toggle = screen.getByRole('button', { name: /studio mode/i });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(actions.toggleStudioMode).toHaveBeenCalledOnce();
    fixture.workbench.runtime.project.studioMode = false;
    fixture.workbench.features.scenes.transition = {} as never;
    view.rerender(<CenterPanel />);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('monitor').dataset.view).toBe('program');
    expect((screen.getByRole('button', { name: /studio mode/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows the sources of Preview in a tab that a selection opens, and channels lead to settings', () => {
    const parts = { addMenu: <button>Add source</button>, body: 'Layers', properties: null };
    const panel = (value: object) => <StreamSourcesProvider value={value as never}><RightPanel onOpenSettings={actions.openSettings} /></StreamSourcesProvider>;
    const view = render(panel(parts));
    expect(screen.queryByText('Layers')).toBeNull();
    fireEvent.click(screen.getByText('Open live source'));
    expect(actions.chooseScene).toHaveBeenCalledWith('live');
    expect(actions.selectSource).toHaveBeenCalledWith('source-live');
    expect(screen.getByText('Layers')).toBeTruthy();
    expect(screen.getByText('Add source')).toBeTruthy();
    expect(screen.getByText('Select a source')).toBeTruthy();
    fireEvent.click(screen.getByText('Channel'));
    expect(screen.getByText('Add channel')).toBeTruthy();
    fireEvent.click(screen.getByText('Channel settings'));
    expect(actions.openSettings).toHaveBeenCalledWith('channels');
    fixture.workbench.features.sources.selectedSourceId = 'source-live';
    view.rerender(panel({ ...parts, properties: 'Properties' }));
    expect(screen.getByText('Properties')).toBeTruthy();
    fixture.workbench.runtime.project.studioMode = false;
    view.rerender(panel({ ...parts }));
    expect(screen.queryByRole('tab', { name: 'Sources' })).toBeNull();
    expect(screen.getByText('Mixer menu')).toBeTruthy();
  });

  it('edits scenes in their own dialog with Studio mode off', async () => {
    const { runtime, features: { workspace } } = fixture.workbench;
    runtime.project.studioMode = false;
    render(<ScenesPanel />);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Preview scene' }), { clientX: 10, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(workspace.beginSceneEdit).toHaveBeenCalledWith('preview');
    fireEvent.click(screen.getByRole('button', { name: 'New scene' }));
    expect(workspace.beginNewScene).toHaveBeenCalledOnce();
    expect(actions.addScene).not.toHaveBeenCalled();
  });

  it('asks before it discards a changed scene, and updates Program only from the button', async () => {
    const { runtime, features: { workspace } } = fixture.workbench;
    const editor = () => <StreamSourcesProvider value={{ body: 'Layers', properties: null } as never}><SceneEditorDialog /></StreamSourcesProvider>;
    const view = render(editor());
    expect(screen.queryByRole('dialog')).toBeNull();
    workspace.sceneEdit = { sceneId: 'preview', isNew: false, changed: false };
    view.rerender(editor());
    expect(screen.getByText('Preview scene, 1 source')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('Program picture')).toBeNull();
    workspace.sceneEdit = { sceneId: 'live', isNew: false, changed: true };
    runtime.activeScene = runtime.liveScene;
    view.rerender(editor());
    expect(screen.getByText('Program picture')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(fixture.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard changes?' })));
    expect(workspace.cancelSceneEdit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Update Program' }));
    expect(workspace.saveSceneEdit).toHaveBeenCalledOnce();
    fixture.confirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(workspace.cancelSceneEdit).toHaveBeenCalledOnce());
  });

  it('previews and transitions scenes, identifies off-playlist output, and accepts scene drops once', () => {
    render(<ScenesPanel />);
    const preview = screen.getByRole('button', { name: /preview scene, in preview/i });
    fireEvent.click(preview);
    fireEvent.doubleClick(preview);
    expect(actions.chooseScene).toHaveBeenCalledWith('preview');
    expect(actions.transitionScene).toHaveBeenCalledWith('preview');
    const elsewhere = screen.getByRole('group', { name: /on air from outside/i });
    fireEvent.click(within(elsewhere).getByText('Live scene'));
    expect(actions.choosePlaylist).toHaveBeenCalledWith('two');
    fireEvent.click(screen.getByRole('button', { name: 'New scene' }));
    expect(actions.addScene).toHaveBeenCalledOnce();
    const data: Record<string, string> = {};
    const transfer = { get types() { return Object.keys(data); }, setData: (type: string, value: string) => { data[type] = value; },
      getData: (type: string) => data[type] ?? '', effectAllowed: '', dropEffect: '' } as unknown as DataTransfer;
    expect(hasSceneDragData(transfer)).toBe(false);
    expect(readSceneDragData(transfer)).toBeNull();
    writeSceneDragData(transfer, 'extra');
    expect(hasSceneDragData(transfer)).toBe(true);
    expect(transfer.effectAllowed).toBe('copy');
    const list = screen.getByRole('list', { name: 'Scenes' }).parentElement!;
    fireEvent.dragOver(list, { dataTransfer: transfer });
    expect(transfer.dropEffect).toBe('copy');
    fireEvent.drop(list, { dataTransfer: transfer });
    expect(actions.addSceneToPlaylist).toHaveBeenCalledWith('extra');
    writeSceneDragData(transfer, 'preview');
    fireEvent.drop(list, { dataTransfer: transfer });
    expect(actions.addSceneToPlaylist).toHaveBeenCalledOnce();
  });

  it('filters the library and keeps tab-specific view choices and add controls', () => {
    render(<StreamSourcesProvider value={{ addMenu: <button>Add source</button> } as never}><LibraryDrawer /></StreamSourcesProvider>);
    fireEvent.change(screen.getByPlaceholderText('Search scenes…'), { target: { value: 'missing' } });
    expect(screen.getByText('No results')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Source' }));
    expect((screen.getByPlaceholderText('Search sources…') as HTMLInputElement).value).toBe('');
    expect(screen.getByText('Media and graphics')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Red' }));
    expect(actions.selectSource).toHaveBeenCalledWith('source-preview');
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Blue' }));
    expect(actions.reuseSource).toHaveBeenCalledWith('source-live');
    expect(screen.getByText('Add source')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Scene' }));
    expect(screen.getByRole('button', { name: 'New scene' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New scene' }));
    expect(actions.addScene).toHaveBeenCalledOnce();
    expect(localStorage.getItem('lumacast.stream.library-tab')).toBe('scene');
  });

  it('renders source thumbnails from the draft and handles missing scenes', () => {
    render(<BinControlsProvider searchValue="" onSearchChange={vi.fn()} viewMode="list" onViewModeChange={vi.fn()} grid={null}>
      <StreamSceneThumbnail sceneId="missing" />
      <StreamSourceThumbnail sceneId="preview" sourceId="source-preview" />
    </BinControlsProvider>);
    expect(screen.getByTestId('thumbnail').textContent).toBe('source-preview');
    expect(fixture.thumbnail).toHaveBeenCalledWith(expect.objectContaining({ sceneId: 'preview', sourceId: 'source-preview' }));
  });

  it('creates and selects playlists without deleting unconfirmed work', async () => {
    actions.addPlaylist.mockReturnValue('new');
    render(<PlaylistsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'New playlist' }));
    expect(actions.addPlaylist).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('Second playlist'));
    expect(actions.choosePlaylist).toHaveBeenCalledWith('two');
  });

  it('renames new playlists and confirms playlist deletion', async () => {
    actions.addPlaylist.mockReturnValue('two');
    render(<PlaylistsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'New playlist' }));
    const name = await screen.findByRole('textbox', { name: 'Rename playlist Second playlist' });
    fireEvent.change(name, { target: { value: '  Evening  ' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(actions.renamePlaylist).toHaveBeenCalledWith('two', 'Evening');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('Second playlist').closest('[role=button]')));
    const options = () => fireEvent.contextMenu(screen.getByText('Second playlist'), { clientX: 10, clientY: 20 });
    options();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    expect(actions.duplicatePlaylist).toHaveBeenCalledWith('two');
    options();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(fixture.confirm).toHaveBeenCalledOnce());
    expect(actions.deletePlaylist).not.toHaveBeenCalled();
    fixture.confirm.mockResolvedValueOnce(true);
    options();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(actions.deletePlaylist).toHaveBeenCalledWith('two'));
  }, 20000);

  it('renames a scene and confirms deletion through its menu', async () => {
    render(<ScenesPanel />);
    const options = () => fireEvent.contextMenu(screen.getByRole('button', { name: /preview scene, in preview/i }), { clientX: 10, clientY: 20 });
    options();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const name = await screen.findByRole('textbox', { name: 'Rename scene Preview scene' });
    fireEvent.change(name, { target: { value: '  New preview  ' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(actions.renameScene).toHaveBeenCalledWith('preview', 'New preview');
    options();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete scene' }));
    await waitFor(() => expect(fixture.confirm).toHaveBeenCalledOnce());
    expect(actions.deleteScenes).not.toHaveBeenCalled();
    fixture.confirm.mockResolvedValueOnce(true);
    options();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete scene' }));
    await waitFor(() => expect(actions.deleteScenes).toHaveBeenCalledWith(['preview']));
  }, 20000);

  it('uses scene and source list menus to add items and respects existing placements', async () => {
    const controls = (children: React.ReactNode, searchValue = '') => (
      <BinControlsProvider searchValue={searchValue} onSearchChange={vi.fn()} viewMode="list" onViewModeChange={vi.fn()} grid={null}>
        {children}
      </BinControlsProvider>
    );
    const view = render(controls(<SceneBin columns={4} />));
    fireEvent.contextMenu(screen.getByText('Extra scene'), { clientX: 10, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add to First playlist' }));
    expect(actions.addSceneToPlaylist).toHaveBeenCalledWith('extra');
    fireEvent.contextMenu(screen.getByText('Preview scene'), { clientX: 10, clientY: 20 });
    expect((await screen.findByRole('menuitem', { name: 'Add to First playlist' })).getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    view.rerender(controls(<SourceBin columns={6} />));
    fireEvent.contextMenu(screen.getByText('Blue'), { clientX: 10, clientY: 20 });
    expect((await screen.findByRole('menuitem', { name: 'Select' })).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to scene' }));
    expect(actions.reuseSource).toHaveBeenCalledWith('source-live');
    view.rerender(controls(<SourceBin columns={6} />, 'missing'));
    expect(screen.getByText('No results')).toBeTruthy();
    fixture.workbench.runtime.project.scenes = [];
    view.rerender(controls(<SourceBin columns={6} />));
    expect(screen.getByText('No sources')).toBeTruthy();
  });

  it('restores valid library choices and resets invalid stored choices', () => {
    localStorage.setItem('lumacast.stream.library-tab', 'source');
    render(<StreamSourcesProvider value={{ addMenu: <button>Add source</button> } as never}><LibraryDrawer /></StreamSourcesProvider>);
    expect(screen.getByPlaceholderText('Search sources…')).toBeTruthy();
    expect(screen.getByText('Add source')).toBeTruthy();
    cleanup();
    localStorage.setItem('lumacast.stream.library-tab', 'invalid');
    render(<StreamSourcesProvider value={{ addMenu: null } as never}><LibraryDrawer /></StreamSourcesProvider>);
    expect(screen.getByPlaceholderText('Search scenes…')).toBeTruthy();
  });

  it('changes library view per tab and keeps the other tab in grid view', async () => {
    render(<StreamSourcesProvider value={{ addMenu: null } as never}><LibraryDrawer /></StreamSourcesProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'View options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'List' }));
    expect(screen.getByText('Preview scene')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Source' }));
    expect(screen.getByRole('button', { name: 'Red' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Scene' }));
    expect(screen.getByText('Preview scene')).toBeTruthy();
  }, 20000);

  it('moves, renames and changes the icon of a playlist from its menu', async () => {
    render(<PlaylistsPanel />);
    const options = () => fireEvent.contextMenu(screen.getByText('Second playlist'), { clientX: 10, clientY: 20 });
    const select = async (name: string) => {
      options();
      fireEvent.click(await screen.findByRole('menuitem', { name }));
    };
    await select('Move up');
    expect(actions.reorderPlaylist).toHaveBeenCalledWith('two', 0);
    await select('Move down');
    expect(actions.reorderPlaylist).toHaveBeenLastCalledWith('two', 2);
    await select('Rename');
    const name = await screen.findByRole('textbox', { name: 'Rename playlist Second playlist' });
    fireEvent.change(name, { target: { value: 'Night' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(actions.renamePlaylist).toHaveBeenCalledWith('two', 'Night');
    await select('Change icon');
    const icons = await screen.findByRole('toolbar', { name: 'Playlist icon' });
    fireEvent.click(within(icons).getByRole('button', { name: 'Sun' }));
    expect(actions.setPlaylistIcon).toHaveBeenCalledWith('two', 'sun');
  }, 30000);

  it('runs scene menu actions and cancels renaming without changing the scene', async () => {
    render(<ScenesPanel />);
    const options = () => fireEvent.contextMenu(screen.getByRole('button', { name: /preview scene, in preview/i }), { clientX: 10, clientY: 20 });
    const select = async (name: string) => {
      options();
      fireEvent.click(await screen.findByRole('menuitem', { name }));
    };
    await select('Transition');
    expect(actions.transitionScene).toHaveBeenCalledWith('preview');
    await select('Duplicate');
    expect(actions.duplicateActiveScene).toHaveBeenCalledWith('preview');
    await select('Remove from playlist');
    expect(actions.removeSceneFromPlaylist).toHaveBeenCalledWith('preview');
    await select('Rename');
    const name = await screen.findByRole('textbox', { name: 'Rename scene Preview scene' });
    fireEvent.change(name, { target: { value: 'Discarded' } });
    fireEvent.keyDown(name, { key: 'Escape' });
    expect(actions.renameScene).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    await select('Rename');
    fireEvent.keyDown(await screen.findByRole('textbox', { name: 'Rename scene Preview scene' }), { key: 'Enter' });
    expect(actions.renameScene).not.toHaveBeenCalled();
    await select('Rename');
    const empty = await screen.findByRole('textbox', { name: 'Rename scene Preview scene' });
    fireEvent.change(empty, { target: { value: '  ' } });
    fireEvent.keyDown(empty, { key: 'Enter' });
    expect(actions.renameScene).not.toHaveBeenCalled();
  }, 30000);

  it('adds a scene to the chosen playlist from its submenu', async () => {
    render(<ScenesPanel />);
    fireEvent.contextMenu(screen.getByRole('button', { name: /preview scene, in preview/i }), { clientX: 10, clientY: 20 });
    const add = await screen.findByRole('menuitem', { name: 'Add to playlist…' });
    fireEvent.click(add);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Second playlist' }));
    expect(actions.addSceneToPlaylist).toHaveBeenCalledWith('preview', 'two');
  }, 30000);

  it('previews and transitions library scenes and writes their drag data in both views', async () => {
    const controls = (mode: 'grid' | 'list') => (
      <BinControlsProvider searchValue="" onSearchChange={vi.fn()} viewMode={mode} onViewModeChange={vi.fn()} grid={null}>
        <SceneBin columns={4} />
      </BinControlsProvider>
    );
    const view = render(controls('grid'));
    const extra = screen.getByRole('button', { name: 'Extra scene' });
    fireEvent.click(extra);
    expect(actions.chooseScene).toHaveBeenCalledWith('extra');
    const data: Record<string, string> = {};
    const transfer = { setData: (type: string, value: string) => { data[type] = value; },
      getData: (type: string) => data[type] ?? '', effectAllowed: '' } as unknown as DataTransfer;
    fireEvent.dragStart(extra, { dataTransfer: transfer });
    expect(readSceneDragData(transfer)).toBe('extra');
    fireEvent.contextMenu(extra, { clientX: 10, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Transition' }));
    expect(actions.transitionScene).toHaveBeenCalledWith('extra');
    fireEvent.contextMenu(extra, { clientX: 10, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    expect(actions.chooseScene).toHaveBeenCalledTimes(2);
    view.rerender(controls('list'));
    const row = screen.getByText('Extra scene').closest('[draggable="true"]')!;
    fireEvent.click(screen.getByRole('button', { name: 'Extra scene' }));
    expect(actions.chooseScene).toHaveBeenCalledTimes(3);
    expect(actions.chooseScene).toHaveBeenLastCalledWith('extra');
    fireEvent.dragStart(row, { dataTransfer: transfer });
    expect(readSceneDragData(transfer)).toBe('extra');
    fireEvent.contextMenu(screen.getByText('Live scene'), { clientX: 10, clientY: 20 });
    expect((await screen.findByRole('menuitem', { name: 'Transition' })).getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  }, 30000);

  it('opens mixer source settings in the scene editor with Studio mode off, and adds nothing to Program', () => {
    const { runtime, features: { workspace } } = fixture.workbench;
    runtime.project.studioMode = false;
    const sources = { addMenu: <button>Add to Program</button> } as never;
    render(<StreamSourcesProvider value={sources}><RightPanel onOpenSettings={actions.openSettings} /><LibraryDrawer /></StreamSourcesProvider>);
    fireEvent.click(screen.getByText('Open missing source'));
    expect(actions.selectSource).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Open live source'));
    expect(workspace.beginSceneEdit).toHaveBeenCalledWith('live');
    expect(actions.chooseScene).not.toHaveBeenCalled();
    expect(actions.selectSource).toHaveBeenLastCalledWith('source-live');
    fireEvent.click(screen.getByRole('tab', { name: 'Source' }));
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Blue' }));
    expect(actions.reuseSource).not.toHaveBeenCalled();
    expect(screen.queryByText('Add to Program')).toBeNull();
    expect((screen.getByRole('button', { name: 'Add source' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('ignores unrelated drags and shows an empty playlist and unlisted on-air scene', () => {
    fixture.workbench.features.playlists.activeScenes = [];
    fixture.workbench.features.playlists.activePlaylist.sceneIds = [];
    fixture.workbench.features.playlists.playlists[1]!.sceneIds = ['extra'];
    render(<ScenesPanel />);
    expect(screen.getByText('No scenes in this playlist')).toBeTruthy();
    expect(screen.getAllByText('No playlist')).toHaveLength(2);
    fireEvent.click(screen.getByText('Live scene'));
    expect(actions.choosePlaylist).not.toHaveBeenCalled();
    const body = screen.getByRole('list', { name: 'Scenes' }).parentElement!;
    const unrelated = { types: ['text/plain'], getData: () => '', dropEffect: 'none' } as unknown as DataTransfer;
    fireEvent.dragOver(body, { dataTransfer: unrelated });
    fireEvent.drop(body, { dataTransfer: unrelated });
    fireEvent.dragLeave(body, { relatedTarget: document.body });
    expect(unrelated.dropEffect).toBe('none');
    expect(actions.addSceneToPlaylist).not.toHaveBeenCalled();
  });

  it('selects and reuses sources from the list and requires a source dock', () => {
    render(<BinControlsProvider searchValue="" onSearchChange={vi.fn()} viewMode="list" onViewModeChange={vi.fn()} grid={null}>
      <SourceBin columns={6} />
    </BinControlsProvider>);
    fireEvent.click(screen.getByText('Red'));
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Blue' }));
    expect(actions.selectSource).toHaveBeenCalledWith('source-preview');
    expect(actions.reuseSource).toHaveBeenCalledWith('source-live');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => renderHook(useStreamSources)).toThrow('useStreamSources must be used inside the Stream screen.');
    } finally {
      log.mockRestore();
    }
  });

  it.each(['grid', 'list'] as const)('renames the focused %s source and confirms library deletion', async (viewMode) => {
    const scenes = fixture.workbench.runtime.project.scenes;
    scenes[2]!.sources.push({ ...scenes[0]!.sources[0]!, id: 'blue-copy' });
    render(<BinControlsProvider searchValue="" onSearchChange={vi.fn()} viewMode={viewMode} onViewModeChange={vi.fn()} grid={null}>
      <SourceBin columns={6} />
    </BinControlsProvider>);
    const row = screen.getByRole('button', { name: 'Blue' });
    const entry = expect.objectContaining({ source: expect.objectContaining({ id: 'source-live' }) });
    fireEvent.doubleClick(screen.getByText('Blue'));
    const input = screen.getByRole('textbox', { name: 'Rename source Blue' });
    expect(actions.reuseSource).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '  Sky  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(actions.renameLibrarySource).toHaveBeenCalledWith(entry, 'Sky');
    fireEvent.keyDown(row, { key: 'F2', altKey: true });
    fireEvent.keyDown(row, { key: 'F2', repeat: true });
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.keyDown(row, { key: 'F2' });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(actions.renameLibrarySource).toHaveBeenCalledOnce();
    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    fireEvent.blur(screen.getByRole('textbox'));
    expect(actions.renameLibrarySource).toHaveBeenCalledOnce();
    fixture.confirm.mockResolvedValueOnce(false);
    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(fixture.confirm).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('2 scenes') }));
    expect(actions.deleteLibrarySource).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: 'Delete', ctrlKey: true });
    expect(fixture.confirm).toHaveBeenCalledOnce();
    fixture.confirm.mockResolvedValueOnce(true);
    fireEvent.keyDown(row, { key: 'Delete' });
    await waitFor(() => expect(actions.deleteLibrarySource).toHaveBeenCalledWith(entry));
    expect(actions.deleteLibrarySource).toHaveBeenCalledOnce();
  });

  it('uses audio icons for audio sources and opens source grid menus', async () => {
    const scene = fixture.workbench.runtime.activeScene;
    const base = scene.sources[0]!;
    scene.sources.push({ ...base, id: 'mic', name: 'Microphone', kind: 'microphone' },
      { ...base, id: 'audio-file', name: 'Audio file', kind: 'media', mediaKind: 'audio' });
    render(<BinControlsProvider searchValue="" onSearchChange={vi.fn()} viewMode="grid" onViewModeChange={vi.fn()} grid={null}>
      <SourceBin columns={6} />
    </BinControlsProvider>);
    expect(screen.getByRole('button', { name: 'Microphone' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Audio file' })).toBeTruthy();
    const red = screen.getByRole('button', { name: 'Red' });
    fireEvent.click(screen.getByRole('button', { name: 'Blue' }));
    expect(actions.selectSource).not.toHaveBeenCalled();
    fireEvent.contextMenu(red, { clientX: 10, clientY: 20 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Select' }));
    expect(actions.selectSource).toHaveBeenCalledWith('source-preview');
  }, 20000);

  it('keeps drag highlighting inside the scene list and clears it on exit', () => {
    fixture.workbench.features.playlists.activePlaylist.sceneIds.push('live');
    const view = render(<ScenesPanel />);
    expect(screen.queryByRole('group', { name: /on air from outside/i })).toBeNull();
    const list = screen.getByRole('list', { name: 'Scenes' });
    const transfer = { types: ['application/x-lumacast-stream-scene'], getData: () => 'extra', dropEffect: '' } as unknown as DataTransfer;
    fireEvent.dragOver(list, { dataTransfer: transfer });
    expect(view.container.querySelector('.ring-2')).toBeTruthy();
    fireEvent(list, new MouseEvent('dragleave', { bubbles: true, relatedTarget: list.firstElementChild }));
    expect(view.container.querySelector('.ring-2')).toBeTruthy();
    fireEvent(list, new MouseEvent('dragleave', { bubbles: true, relatedTarget: document.body }));
    expect(view.container.querySelector('.ring-2')).toBeNull();
  });

  it('persists keyboard reordering of playlists and their scenes', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    try {
      rect.mockImplementation(function (this: HTMLElement) {
        const labels = Array.from(document.querySelectorAll('[data-rename-field="display"]'));
        const label = this.matches('[data-rename-field="display"]') ? this : this.querySelector('[data-rename-field="display"]');
        return new DOMRect(0, Math.max(0, label ? labels.indexOf(label) : 0) * 40, 200, 32);
      });
      const playlists = render(<PlaylistsPanel />);
      const row = screen.getByText('First playlist').closest('[role="button"]') as HTMLElement;
      row.focus();
      fireEvent.keyDown(row, { key: 'Enter', code: 'Enter' });
      expect(actions.choosePlaylist).toHaveBeenCalledWith('one');
      fireEvent.keyDown(row, { key: ' ', code: 'Space' });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
      fireEvent.keyDown(document, { key: ' ', code: 'Space' });
      await waitFor(() => expect(actions.reorderPlaylist).toHaveBeenCalledWith('one', 1));
      playlists.unmount();

      const { runtime, features } = fixture.workbench;
      features.playlists.activeScenes = [runtime.project.scenes[1]!, runtime.project.scenes[2]!];
      features.playlists.activePlaylist.sceneIds.push('extra');
      rect.mockImplementation(function (this: HTMLElement) {
        const labels = ['Preview scene, in Preview', 'Extra scene'];
        const surface = this.matches('button[aria-label]') ? this : this.querySelector('button[aria-label="Preview scene, in Preview"], button[aria-label="Extra scene"]');
        return new DOMRect(0, Math.max(0, labels.indexOf(surface?.getAttribute('aria-label') ?? '')) * 40, 200, 32);
      });
      render(<ScenesPanel />);
      const scene = screen.getByRole('button', { name: /preview scene, in preview/i });
      scene.focus();
      fireEvent.keyDown(scene, { key: 'Enter', code: 'Enter' });
      fireEvent.click(scene);
      expect(actions.chooseScene).toHaveBeenCalledWith('preview');
      fireEvent.keyDown(scene, { key: ' ', code: 'Space' });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
      fireEvent.keyDown(document, { key: ' ', code: 'Space' });
      await waitFor(() => expect(actions.reorderPlaylistScene).toHaveBeenCalledWith('preview', 1));
    } finally {
      rect.mockRestore();
    }
  }, 30000);
});
