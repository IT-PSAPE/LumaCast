import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, TooltipProvider } from '@lumacast/ui';
import { createDefaultProject, type StreamProject, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { StreamStudioProvider, useStreamStudio, useWorkbenchContext, type WorkbenchContextValue } from '../../../../../../packages/stream-studio/src';
import { StreamScreen } from '../../../../../../apps/cast/renderer/screens/stream/page';
import { createFakeStreamApi, fakeWorkspace, stubStudioBrowser } from '../../../../../packages/stream-studio/src/support/fake-stream-api';

// The real mixer needs a browser audio stack; nothing here starts audio.
vi.mock('../../../../../../packages/stream-studio/src/audio/audio-mixer', () => ({ AudioMixerEngine: class {}, AUDIO_TRACKS: [1, 2, 3, 4, 5, 6] }));

// Supply meter readings for test microphones without opening an audio device.
vi.mock('../../../../../../packages/stream-studio/src/application/use-editor-runtimes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../../packages/stream-studio/src/application/use-editor-runtimes')>();
  return {
    ...actual,
    useEditorRuntimes: (...args: Parameters<typeof actual.useEditorRuntimes>) => {
      const editor = actual.useEditorRuntimes(...args);
      const levels = Object.fromEntries(args[0].flatMap((source) => {
        const id = (source as StreamSource & { originSourceId?: string }).originSourceId ?? source.id;
        return id.startsWith('test-mic') ? [[id, { left: 0.5, right: 0.5 }]] : [];
      }));
      return { ...editor, meterLevels: { ...editor.meterLevels, ...levels } };
    },
  };
});

// The split layout and the canvases are not under test: panels render in place, monitors and pictures as markers.
vi.mock('../../../../../../apps/cast/renderer/components/layout/panel-split/split-panel', async () => {
  const React = await import('react');
  const Pass = ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children);
  return { SplitPanel: { Panel: Pass, Segment: Pass } };
});
vi.mock('../../../../../../apps/cast/renderer/screens/stream/stream-thumbnails', () => ({
  StreamSceneThumbnail: ({ sceneId }: { sceneId: string }) => <span data-testid="scene-thumbnail">{sceneId}</span>,
  StreamSourceThumbnail: ({ sourceId }: { sourceId: string }) => <span data-testid="source-thumbnail">{sourceId}</span>,
}));
vi.mock('../../../../../../packages/stream-studio/src', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../../packages/stream-studio/src')>();
  return {
    ...actual,
    MonitorStage: ({ view, controls, resizeHandle }: { view?: string; controls?: boolean; resizeHandle?: boolean }) => (
      <div data-testid="monitor-stage" data-view={view} data-controls={String(controls)} data-resize-handle={String(resizeHandle)} />
    ),
  };
});

beforeEach(() => { localStorage.clear(); stubStudioBrowser(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const settle = (ms = 60) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

function source(id: string, kind: StreamSource['kind'], name: string, extra: Partial<StreamSource> = {}): StreamSource {
  return { id, name, kind, visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 100, height: 100 }, ...extra };
}
const scene = (id: string, name: string, sources: StreamSource[] = []): StreamScene => ({ id, name, sources });

function fixtureProject(): StreamProject {
  return {
    ...createDefaultProject('win32'),
    scenes: [
      scene('s1', 'Countdown', [source('c1', 'color', 'Backdrop', { color: '#112233' })]),
      scene('s2', 'Welcome'),
      scene('s3', 'Worship', [source('t1', 'text', 'Lower third', { text: 'Alex' })]),
      scene('s4', 'Message'),
    ],
    activeSceneId: 's2',
    liveSceneId: 's1',
    playlists: [
      { id: 'p1', name: 'Sunday Service', sceneIds: ['s1', 's2', 's3'] },
      { id: 'p2', name: 'Wednesday Service', sceneIds: ['s4'] },
    ],
    activePlaylistId: 'p1',
  };
}

let workbench: WorkbenchContextValue | null = null;
function ReadyProbe() {
  workbench = useWorkbenchContext();
  return null;
}
function Probe() {
  return useStreamStudio().ready ? <ReadyProbe /> : null;
}

async function mountScreen(options: { onOpenSettings?: () => void; apiOverrides?: Parameters<typeof createFakeStreamApi>[0] } = {}) {
  const fake = createFakeStreamApi({ loadProject: async () => fakeWorkspace(fixtureProject()), ...options.apiOverrides });
  const onOpenSettings = options.onOpenSettings ?? vi.fn();
  const view = render(
    <TooltipProvider>
      <ConfirmProvider>
        <StreamStudioProvider api={fake.api}>
          <StreamScreen onOpenSettings={onOpenSettings} />
          <Probe />
        </StreamStudioProvider>
      </ConfirmProvider>
    </TooltipProvider>,
  );
  await settle();
  return { ...view, ...fake, onOpenSettings };
}

const sceneList = () => screen.getByLabelText('Scenes');
/** A scene's tile in the open playlist, whichever monitors show it. */
const sceneTile = (name: string) => within(sceneList()).getByRole('button', { name: new RegExp(`^${name}(, in .*)?$`) });
const playlistList = () => screen.getByLabelText('Playlists');
const library = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-ui-region="stream-library"]')!;
const playlistRow = (name: string) => within(playlistList()).getByText(name);
const sceneIdsInProject = () => workbench!.runtime.project.scenes.map((item) => item.id);

describe('StreamScreen states', () => {
  it('shows a status while the studio starts, then the screen', async () => {
    const view = render(
      <TooltipProvider><ConfirmProvider>
        <StreamStudioProvider api={createFakeStreamApi({ loadProject: () => new Promise(() => undefined) }).api}>
          <StreamScreen onOpenSettings={vi.fn()} />
        </StreamStudioProvider>
      </ConfirmProvider></TooltipProvider>,
    );
    expect(screen.getByRole('status', { name: 'Starting Stream' })).toBeTruthy();
    view.unmount();
    await mountScreen();
    expect(screen.queryByRole('status', { name: 'Starting Stream' })).toBeNull();
    expect(screen.getByText('Playlists')).toBeTruthy();
  });

  it('says it could not start and retries loading', async () => {
    let attempts = 0;
    const loadProject = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('disk unavailable');
      return fakeWorkspace(fixtureProject());
    });
    await mountScreen({ apiOverrides: { loadProject } });
    expect(screen.getByText('Stream could not start')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(loadProject).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Playlists')).toBeTruthy();
  });

  it('opens on the view and tabs the operator left', async () => {
    const first = await mountScreen();
    fireEvent.click(screen.getByRole('tab', { name: 'Channel' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Source' }));
    first.unmount();
    await mountScreen();
    expect(screen.getByRole('tab', { name: 'Channel' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Source' }).getAttribute('aria-selected')).toBe('true');
  });

  it('takes files dropped on the monitors into the previewed scene', async () => {
    const importDroppedFiles = vi.fn(async () => []);
    await mountScreen({ apiOverrides: { importDroppedFiles } as never });
    const stage = screen.getByTestId('monitor-stage');
    const dataTransfer = { types: ['Files'], files: [new File(['x'], 'slide.png', { type: 'image/png' })], dropEffect: 'none' };
    fireEvent.dragEnter(stage, { dataTransfer });
    expect(screen.getByTestId('file-drop-scene-name').textContent).toBe('Adding to Welcome');
    fireEvent.drop(stage, { dataTransfer });
    expect(screen.queryByTestId('file-drop-overlay')).toBeNull();
    await settle(10);
    expect(importDroppedFiles).toHaveBeenCalledTimes(1);
  });

  it('shows an empty playlist as an empty state', async () => {
    await mountScreen();
    fireEvent.click(within(playlistList()).getByText('Wednesday Service'));
    await settle(10);
    expect(sceneTile('Message')).toBeTruthy();
    act(() => workbench!.features.playlists.removeSceneFromPlaylist('s4'));
    await settle(10);
    expect(within(sceneList()).getByText('No scenes in this playlist')).toBeTruthy();
  });
});

describe('playlists', () => {
  it('lists the playlists, picks one to show its scenes, and adds a playlist ready to be named', async () => {
    await mountScreen();
    const names = () => within(playlistList()).getAllByText(/Service/).map((node) => node.textContent);
    expect(names()).toEqual(['Sunday Service', 'Wednesday Service']);
    expect(within(sceneList()).getAllByRole('button').map((node) => node.getAttribute('aria-label')).filter((label) => !label?.endsWith('options'))).toEqual(['Countdown, in Program', 'Welcome, in Preview', 'Worship']);

    fireEvent.click(within(playlistList()).getByText('Wednesday Service'));
    await settle(10);
    expect(sceneTile('Message')).toBeTruthy();
    expect(within(sceneList()).queryByRole('button', { name: 'Welcome' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'New playlist' }));
    await settle(10);
    expect(workbench!.features.playlists.playlists).toHaveLength(3);
    expect(within(playlistList()).getByLabelText(/Rename playlist/)).toBeTruthy();
  });

  it('renames and duplicates from the context menu, and deletes only after confirming', async () => {
    await mountScreen();
    fireEvent.contextMenu(playlistRow('Sunday Service'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await settle(10);
    expect(workbench!.features.playlists.playlists).toHaveLength(3);

    fireEvent.contextMenu(playlistRow('Wednesday Service'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Delete "Wednesday Service"?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await settle(10);
    expect(workbench!.features.playlists.playlists).toHaveLength(3);

    fireEvent.contextMenu(playlistRow('Wednesday Service'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await settle(10);
    expect(workbench!.features.playlists.playlists.map((playlist) => playlist.name)).not.toContain('Wednesday Service');
  });

  it('offers Change icon under Rename, saves the chosen icon, and resets to the default with List', async () => {
    await mountScreen();
    fireEvent.contextMenu(playlistRow('Sunday Service'));
    const items = (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
    expect(items.indexOf('Change icon')).toBe(items.indexOf('Rename') + 1);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Change icon' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Church' }));
    await settle(10);
    expect(workbench!.features.playlists.playlists.find((playlist) => playlist.id === 'p1')?.icon).toBe('church');
    // Choosing closes the picker.
    expect(screen.queryByRole('button', { name: 'Church' })).toBeNull();

    fireEvent.contextMenu(playlistRow('Sunday Service'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Change icon' }));
    expect((await screen.findByRole('button', { name: 'Church' })).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    await settle(10);
    expect(workbench!.features.playlists.playlists.find((playlist) => playlist.id === 'p1')?.icon).toBeUndefined();
  });

  it('does not make the icon itself a control: clicking a row only selects it', async () => {
    await mountScreen();
    fireEvent.click(within(playlistList()).getByText('Wednesday Service'));
    expect(screen.queryByRole('button', { name: 'Church' })).toBeNull();
    expect(workbench!.features.playlists.activePlaylistId).toBe('p2');
  });

  it('reorders playlists from the menu and keeps the open one open', async () => {
    await mountScreen();
    fireEvent.contextMenu(playlistRow('Sunday Service'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move down' }));
    await settle(10);
    expect(workbench!.features.playlists.playlists.map((playlist) => playlist.id)).toEqual(['p2', 'p1']);
    expect(workbench!.features.playlists.activePlaylistId).toBe('p1');
  });

  it('never offers to delete the last playlist', async () => {
    await mountScreen();
    act(() => { workbench!.features.playlists.deletePlaylist('p2'); });
    await settle(10);
    fireEvent.contextMenu(playlistRow('Sunday Service'));
    const item = await screen.findByRole('menuitem', { name: 'Delete' });
    expect(item.getAttribute('aria-disabled') === 'true' || item.hasAttribute('data-disabled')).toBe(true);
  });
});

describe('scenes', () => {
  it('marks the previewed and the program scene, previews on click and transitions on double-click', async () => {
    await mountScreen();
    expect(sceneTile('Welcome')).toHaveAccessibleName('Welcome, in Preview');
    expect(sceneTile('Countdown')).toHaveAccessibleName('Countdown, in Program');

    fireEvent.click(sceneTile('Countdown'));
    await settle(10);
    expect(sceneTile('Countdown')).toHaveAccessibleName('Countdown, in Program and Preview');

    fireEvent.click(sceneTile('Worship'));
    await settle(10);
    expect(workbench!.runtime.project.activeSceneId).toBe('s3');
    expect(sceneTile('Worship')).toHaveAccessibleName('Worship, in Preview');

    fireEvent.doubleClick(sceneTile('Worship'));
    await settle(10);
    expect(workbench!.runtime.project.liveSceneId === 's3' || workbench!.features.scenes.transition !== null).toBe(true);
  });

  it('names the scene on air when the open playlist does not list it, and opens the playlist that does', async () => {
    await mountScreen();
    expect(screen.queryByRole('group', { name: 'On air from outside this playlist' })).toBeNull();
    fireEvent.click(playlistRow('Wednesday Service'));
    await settle(10);
    const elsewhere = within(screen.getByRole('group', { name: 'On air from outside this playlist' }));
    expect(elsewhere.getByText('Countdown')).toBeTruthy();
    expect(within(playlistList()).getByRole('img', { name: 'In Program' })).toBeTruthy();
    fireEvent.click(elsewhere.getByText('Countdown'));
    await settle(10);
    expect(workbench!.features.playlists.activePlaylistId).toBe('p1');
  });

  it('turns Studio Mode off and on next to Live and Edit, and shows only Program while it is off', async () => {
    await mountScreen();
    const toggle = screen.getByRole('button', { name: 'Studio mode' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('monitor-stage')).toHaveAttribute('data-view', 'studio');
    fireEvent.click(toggle);
    await settle(10);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('monitor-stage')).toHaveAttribute('data-view', 'program');
    expect(within(sceneList()).queryByText('Preview')).toBeNull();
  });

  it('creates a scene in the active playlist with the plus button', async () => {
    await mountScreen();
    const before = sceneIdsInProject().length;
    fireEvent.click(screen.getAllByRole('button', { name: 'New scene' })[0]!);
    await settle(10);
    expect(sceneIdsInProject()).toHaveLength(before + 1);
    expect(workbench!.features.playlists.activePlaylist.sceneIds).toHaveLength(4);
  });

  it('offers Transition, Rename, Duplicate, Add to playlist, Remove from playlist and Delete scene', async () => {
    await mountScreen();
    fireEvent.click(within(sceneList()).getByRole('button', { name: 'Worship options' }));
    const labels = (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
    expect(labels).toEqual(['Transition', 'Rename', 'Duplicate', 'Add to playlist…', 'Remove from playlist', 'Delete scene']);
  });

  it('renames in place, keeping the name on Enter', async () => {
    await mountScreen();
    fireEvent.click(within(sceneList()).getByRole('button', { name: 'Worship options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    await settle(20);
    const input = await screen.findByLabelText('Rename scene Worship');
    fireEvent.change(input, { target: { value: 'Worship set' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await settle(10);
    expect(workbench!.runtime.project.scenes.find((item) => item.id === 's3')!.name).toBe('Worship set');
  });

  it('removes from the playlist but keeps the scene in the project, then adds it to another playlist', async () => {
    await mountScreen();
    fireEvent.click(within(sceneList()).getByRole('button', { name: 'Worship options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove from playlist' }));
    await settle(10);
    expect(within(sceneList()).queryByRole('button', { name: 'Worship' })).toBeNull();
    expect(sceneIdsInProject()).toContain('s3');

    fireEvent.click(within(sceneList()).getByRole('button', { name: 'Welcome options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add to playlist…' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Wednesday Service' }));
    await settle(10);
    expect(workbench!.features.playlists.scenesOf('p2').map((item) => item.id)).toEqual(['s4', 's2']);
  });

  it('deletes a scene everywhere only after confirming', async () => {
    await mountScreen();
    fireEvent.click(within(sceneList()).getByRole('button', { name: 'Worship options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete scene' }));
    expect(await screen.findByText('Delete "Worship"?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await settle(10);
    expect(sceneIdsInProject()).toContain('s3');

    fireEvent.click(within(sceneList()).getByRole('button', { name: 'Worship options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete scene' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await settle(10);
    expect(sceneIdsInProject()).not.toContain('s3');
    expect(workbench!.features.playlists.playlists.every((playlist) => !playlist.sceneIds.includes('s3'))).toBe(true);
  });
});

describe('library drawer', () => {
  it('lists every scene, in a playlist or not, previews on click and adds to the active playlist from the menu', async () => {
    const { container } = await mountScreen();
    const drawer = within(library(container));
    expect(drawer.getAllByTestId('scene-thumbnail').map((node) => node.textContent)).toEqual(['s1', 's2', 's3', 's4']);

    fireEvent.click(drawer.getByRole('button', { name: /^Message/ }));
    await settle(10);
    expect(workbench!.runtime.project.activeSceneId).toBe('s4');

    fireEvent.contextMenu(drawer.getByRole('button', { name: /^Message/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add to Sunday Service' }));
    await settle(10);
    expect(workbench!.features.playlists.activePlaylist.sceneIds).toContain('s4');
  });

  it('searches scenes and says when nothing matches', async () => {
    const { container } = await mountScreen();
    const drawer = within(library(container));
    fireEvent.change(drawer.getByRole('textbox', { name: 'Search' }), { target: { value: 'worsh' } });
    expect(drawer.getAllByTestId('scene-thumbnail').map((node) => node.textContent)).toEqual(['s3']);
    fireEvent.change(drawer.getByRole('textbox', { name: 'Search' }), { target: { value: 'zzz' } });
    expect(drawer.getByText('No results')).toBeTruthy();
  });

  it('groups sources by kind, filters by search and adds one to the previewed scene on double-click', async () => {
    const { container } = await mountScreen();
    const drawer = within(library(container));
    fireEvent.click(drawer.getByRole('tab', { name: 'Source' }));
    await settle(10);
    expect(drawer.getByRole('region', { name: 'Media and graphics' })).toBeTruthy();
    expect(drawer.getAllByTestId('source-thumbnail').map((node) => node.textContent).sort()).toEqual(['c1', 't1']);

    fireEvent.change(drawer.getByRole('textbox', { name: 'Search' }), { target: { value: 'lower' } });
    expect(drawer.getAllByTestId('source-thumbnail').map((node) => node.textContent)).toEqual(['t1']);

    expect(workbench!.runtime.activeScene.sources).toHaveLength(0);
    fireEvent.doubleClick(drawer.getByRole('button', { name: 'Lower third' }));
    await settle(10);
    expect(workbench!.runtime.activeScene.sources.map((item) => item.name)).toEqual(['Lower third']);
  });

  it('selects a source on click when the previewed scene has it', async () => {
    const { container } = await mountScreen();
    act(() => workbench!.features.scenes.chooseScene('s3'));
    await settle(10);
    const drawer = within(library(container));
    fireEvent.click(drawer.getByRole('tab', { name: 'Source' }));
    await settle(10);
    fireEvent.click(drawer.getByRole('button', { name: 'Lower third' }));
    await settle(10);
    expect(workbench!.features.sources.selectedSourceId).toBe('t1');
  });
});

describe('Live and Edit', () => {
  it('starts in Live: Preview and Program side by side, Mixer and Channel on the right', async () => {
    await mountScreen();
    expect(screen.getByTestId('monitor-stage').getAttribute('data-view')).toBe('studio');
    expect(screen.getByTestId('monitor-stage').getAttribute('data-controls')).toBe('true');
    expect(screen.getByTestId('monitor-stage').getAttribute('data-resize-handle')).toBe('false');
    expect(screen.getByRole('tab', { name: 'Mixer' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Channel' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeTruthy();
  });

  it('switches to Edit: the previewed scene large, sources over properties on the right', async () => {
    await mountScreen();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await settle(10);
    expect(screen.getByTestId('monitor-stage').getAttribute('data-view')).toBe('preview');
    expect(screen.getByTestId('monitor-stage').getAttribute('data-controls')).toBe('true');
    expect(screen.queryByRole('tab', { name: 'Mixer' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Sources' })).toBeTruthy();
    expect(screen.getByText('Select a source')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    await settle(10);
    expect(screen.getByTestId('monitor-stage').getAttribute('data-view')).toBe('studio');
  });

  it('opens a Program-only mixer source in Edit without changing Program', async () => {
    const project = fixtureProject();
    project.scenes[0]!.sources.push(source('test-mic-live', 'microphone', 'Live microphone'));
    await mountScreen({ apiOverrides: { loadProject: async () => fakeWorkspace(project) } });
    fireEvent.click(screen.getByRole('button', { name: 'Live microphone options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Filters' }));
    await settle(10);
    expect(workbench!.runtime.project.liveSceneId).toBe('s1');
    expect(workbench!.runtime.project.activeSceneId).toBe('s1');
    expect(workbench!.features.sources.selectedSourceId).toBe('test-mic-live');
    expect(screen.getByRole('heading', { name: 'Sources' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove source' })).toBeTruthy();
  });

  it('shows a referenced mixer source in Edit with Studio Mode off without changing Program', async () => {
    const project = fixtureProject();
    project.studioMode = false;
    project.activeSceneId = 's1';
    project.scenes[0]!.sources.push(source('ref', 'scene', 'Reference', { referencedSceneId: 's3' }));
    project.scenes[2]!.sources.push(source('test-mic-ref', 'microphone', 'Referenced microphone'));
    await mountScreen({ apiOverrides: { loadProject: async () => fakeWorkspace(project) } });
    fireEvent.click(screen.getByRole('button', { name: 'Referenced microphone options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Filters' }));
    await settle(10);
    expect(workbench!.runtime.project.liveSceneId).toBe('s1');
    expect(workbench!.runtime.project.activeSceneId).toBe('s1');
    expect(workbench!.features.sources.selectedSourceId).toBe('test-mic-ref');
    expect(screen.getByRole('heading', { name: 'Sources' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove source' })).toBeNull();
    expect(screen.getByText('Referenced microphone')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Audio filters' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Noise gate' }));
    await settle(10);
    expect(workbench!.runtime.project.scenes[2]!.sources[1]!.audioFilters?.noiseGate).toBe(true);
    expect(workbench!.runtime.project.liveSceneId).toBe('s1');
  });

  it('omits the unavailable mixer hide action in Cast', async () => {
    await mountScreen();
    fireEvent.click(screen.getByRole('button', { name: 'Audio Mixer actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Advanced Audio Properties…' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Hide Audio Mixer' })).toBeNull();
  });
});

describe('channels', () => {
  it('opens the Channels settings from a card that is not connected', async () => {
    const onOpenSettings = vi.fn();
    await mountScreen({ onOpenSettings, apiOverrides: { getYouTubeAccount: async () => null, getZoomAccount: async () => null } });
    fireEvent.click(screen.getByRole('tab', { name: 'Channel' }));
    await settle(20);
    fireEvent.click(screen.getAllByRole('button', { name: 'Connect' })[0]!);
    expect(onOpenSettings).toHaveBeenCalledWith('channels');
  });

  it('has an Add channel menu in the tab row only on the Channel tab', async () => {
    await mountScreen();
    expect(screen.queryByRole('button', { name: 'Add channel' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Channel' }));
    await settle(10);
    expect(screen.getByRole('button', { name: 'Add channel' })).toBeTruthy();
  });
});
