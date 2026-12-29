// @vitest-environment jsdom
import type { PropsWithChildren, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Automation } from '@lumacast/automation';
import { SESSION_OFF, type SessionRole, type SessionState } from '@lumacast/protocol';
import { ConfirmProvider } from '@lumacast/ui';
import { BinControlsProvider } from '@renderer/components/controls/bin-controls';
import { useSessionStore } from '@renderer/contexts/session/session-store';
import { AudioBinPanel } from '@renderer/features/assets/audio/audio-bin-panel';
import { MediaBinPanel } from '@renderer/features/assets/media/media-bin-panel';
import { AutomationCard } from '@renderer/features/automation/automation-card-body';
import { SlideBrowserContent } from '@renderer/features/items/slide-browser-content';
import { AudioTransportControls } from '@renderer/features/playback/bin-transport-controls';
import { ProgramPanel } from '@renderer/screens/show/program-panel';
import { RunControls } from '@renderer/screens/automation-editor/run-controls';

const live = vi.hoisted(() => ({
  clearLayer: vi.fn(), setOverlayMode: vi.fn(), activateOverlay: vi.fn(), setStage: vi.fn(), setMediaLayer: vi.fn(),
  armVideo: vi.fn(), armAudio: vi.fn(), clearAudio: vi.fn(), clearAll: vi.fn(), activateSlide: vi.fn(),
  toggle: vi.fn(), reset: vi.fn(), resetAll: vi.fn(), pauseAll: vi.fn(),
  play: vi.fn(), pause: vi.fn(), seekTo: vi.fn(), togglePlayback: vi.fn(), toggleLoop: vi.fn(), toggleMuted: vi.fn(), setVolume: vi.fn(),
  runCurrentAutomation: vi.fn(async () => {}), runAutomation: vi.fn(async () => {}), stopAutomation: vi.fn(), cancelActiveAutomations: vi.fn(),
  setProgramSurface: vi.fn(), saveSchedule: vi.fn(async () => {}),
}));
const open = vi.hoisted(() => ({
  browse: vi.fn(), createTimer: vi.fn(async () => null), createStage: vi.fn(async () => 'new-stage'), setMode: vi.fn(),
  editStage: vi.fn(), rename: vi.fn(), openAutomation: vi.fn(),
}));
const fixture = vi.hoisted(() => {
  const media = (id: string, type: string) => ({ id, name: id, type, src: `cast-media://${id}`, thumbnailSrc: null, width: 1, height: 1, duration: null, codec: null, order: 0, createdAt: '', updatedAt: '' });
  const layout = (id: string) => ({ id, slideId: id, name: id, width: 1920, height: 1080, enabled: true, elements: [], order: 0, animation: { kind: 'none', durationMs: 0 }, createdAt: '', updatedAt: '' });
  return {
    overlays: [layout('Lower third')], stages: [layout('Main stage')],
    media: [media('Photo', 'image'), media('Clip', 'video')], audio: media('Song', 'audio'),
    slides: [{ id: 'a' }, { id: 'b' }],
    timers: [{ id: 'count', name: 'Countdown', kind: 'countdown', durationSeconds: 300, targetTime: null, elapsedStartSeconds: 0, elapsedEndSeconds: null, allowOverrun: false, format: 'mm:ss', thresholds: [], order: 0, createdAt: '', updatedAt: '' }],
    syncEnabled: true, isRunning: false,
  };
});

vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: {}, guarded: vi.fn(), errorMessage: String }));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ setStatusText: vi.fn(), mutatePatch: vi.fn() }) }));
vi.mock('@renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentOutputItemRef: { type: 'lyric', id: 'song' }, currentItemRef: { type: 'lyric', id: 'song' }, currentItem: { id: 'song' }, currentPlaylistRows: [] }),
}));
vi.mock('@renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({
    state: { workbenchMode: 'show', slideBrowserMode: 'grid', deckBrowserGridItemSize: 2, deckBrowserGridSizeMin: 1, deckBrowserGridSizeMax: 6, deckBrowserGridSizeStep: 1, programMode: 'single', programSingleSurface: 'preview' },
    actions: { setWorkbenchMode: open.setMode, setProgramSingleSurface: live.setProgramSurface }, overlayStack: { stack: [] },
  }),
}));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({ deleteMedia: vi.fn() }),
  useElementActions: () => ({ deleteMedia: vi.fn() }),
  useThumbnailScene: () => (id: string) => ({ id, width: 1920, height: 1080 }),
}));
vi.mock('@renderer/contexts/asset-editor/asset-editor-context', () => ({
  useOverlayEditor: () => ({ overlays: fixture.overlays, createOverlay: vi.fn(), setCurrentOverlayId: vi.fn(), updateOverlayDraft: open.rename }),
  useStageEditor: () => ({ createStage: open.createStage, setCurrentStageId: open.editStage, updateStageDraft: open.rename }),
  useThemeEditor: () => ({}),
}));
vi.mock('@renderer/contexts/playback/playback-context', () => {
  const transport = { isPlaying: true, loopEnabled: false, muted: false, volume: 0.5, duration: 20, currentTime: 3, getCurrentTime: () => 3 };
  return {
    usePresentationLayers: () => ({ ...live, mediaLayerAsset: {}, videoLayerAsset: {}, contentLayerVisible: true, activeOverlays: [{}], overlayMode: 'single' }),
    usePresentationLayerActions: () => live,
    usePresentationMediaLayer: () => ({ mediaLayerAssetId: null, videoLayerAssetId: null, setMediaLayerAsset: live.setMediaLayer }),
    usePresentationOverlayLayer: () => ({ activeOverlayIds: [], activateOverlay: live.activateOverlay }),
    useStagePlayback: () => ({ currentStageId: 'Main stage', setCurrentStageId: live.setStage }),
    useAudio: () => ({ ...live, ...transport, audioAssets: [fixture.audio], currentAudioAssetId: 'Song', currentAudioAsset: fixture.audio }),
    useVideo: () => ({ ...live, ...transport }),
  };
});
vi.mock('@renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    slides: fixture.slides, currentSlideIndex: 0, browsedLiveSlideId: null, slideElementsById: new Map(),
    activateSlide: live.activateSlide, setCurrentSlideIndex: open.browse, reorderSlide: vi.fn(), duplicateSlide: vi.fn(), deleteSlide: vi.fn(),
  }),
}));
vi.mock('@renderer/contexts/timers/timers-context', () => ({
  useTimers: () => ({ ...live, timers: fixture.timers, runStates: {}, readings: {}, createTimer: open.createTimer, updateTimer: vi.fn(), deleteTimer: vi.fn(), duplicateTimer: vi.fn() }),
}));
vi.mock('@renderer/contexts/playback-schedules-context', () => {
  const schedules = [{
    id: 'sync:audio:Song', kind: 'audio-sync', mediaAssetId: 'Song', itemRef: { type: 'lyric', id: 'song' }, enabled: true,
    markers: [{ id: 'marker', timeMs: 5000, slideId: 'a' }], createdAt: '', updatedAt: '',
  }];
  return { usePlaybackSchedules: () => ({ schedules, saveSchedule: live.saveSchedule, deleteSchedule: vi.fn(), syncSuspended: false, activeSyncKind: null, resumeSync: vi.fn() }) };
});
vi.mock('@lumacast/automation', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/automation')>(), mediaSyncScheduleId: (kind: string, id: string) => `sync:${kind}:${id}`,
}));
vi.mock('@renderer/contexts/use-project-content', () => {
  const slidesForItemRef = () => fixture.slides;
  const content = {
    mediaAssets: fixture.media, stages: fixture.stages, lyrics: [], presentations: [], slides: fixture.slides, liveSlidesById: new Map(fixture.slides.map((slide) => [slide.id, slide])),
    slideTagsById: new Map(), slidesForItemRef, resolveItemRef: () => ({ id: 'song', title: 'Song' }),
  };
  return { useProjectContent: () => content };
});
vi.mock('@renderer/hooks/use-clear-all-output', () => ({ useClearAllOutput: () => live.clearAll }));
vi.mock('@renderer/features/playback/surfaces-area', () => ({ SurfacesArea: () => null }));
vi.mock('@renderer/features/playback/program-mode-header', () => ({ ProgramModeHeader: () => null }));
vi.mock('@renderer/features/playback/use-audio-waveform', () => ({ useAudioWaveform: () => ({ status: 'ready', peaks: [] }) }));
vi.mock('@renderer/features/automation', () => ({
  AutomationBinPanel: () => <p>Automation list</p>,
  useAutomation: () => ({ actions: { ...live, createAutomation: vi.fn() } }),
}));
vi.mock('@renderer/features/automation/flow-thumbnail', () => ({ FlowThumbnail: () => null }));
vi.mock('@renderer/screens/automation-editor/screen-context', () => ({
  useAutomationEditorScreen: () => ({
    state: { currentAutomation: { id: 'demo' }, steps: [{}], run: null, isRunning: fixture.isRunning, hasPendingChanges: false, isPushingChanges: false },
    actions: live,
  }),
}));
vi.mock('@renderer/components/display/lazy-scene-stage', () => ({ LazySceneStage: () => null }));
vi.mock('@renderer/components/display/scene-frame', () => ({ SceneFrame: ({ children }: { children?: ReactNode }) => <div>{children}</div> }));
vi.mock('@renderer/components/layout/thumbnail-grid', () => ({ VirtualizedThumbnailGrid: ({ children }: PropsWithChildren) => <div>{children}</div> }));
vi.mock('@renderer/components/layout/virtualized-list', () => ({ VirtualizedList: ({ children }: PropsWithChildren) => <div>{children}</div> }));

const ALL: SessionRole[] = ['show', 'stream', 'automation'];
/** A session where Ana owns every role except the ones given to this operator, Ben. */
function session(mine: SessionRole[] = [], patch: object = {}): SessionState {
  const owner = (role: SessionRole) => (mine.includes(role) ? 'ben' : 'ana');
  return {
    phase: 'active', sessionId: 's', sessionName: 'Sunday', epoch: 1, selfId: 'ben',
    roster: {
      hostId: 'ana',
      members: [{ id: 'ana', name: 'Ana', joinOrder: 0, canHost: true, online: true }, { id: 'ben', name: 'Ben', joinOrder: 1, canHost: true, online: true }],
      owners: { show: owner('show'), stream: owner('stream'), automation: owner('automation') },
    },
    connection: 'connected', joinRequests: [], people: [], invitations: [], roleRequests: [], clockOffsetMs: 0, pendingMedia: 0, ...patch,
  };
}
const use = (next: SessionState) => act(() => { useSessionStore.setState({ session: next }); });
/** Who the visible lock lines name. The name is an element of its own, so the line is read as a whole. */
const lockLines = () => [...document.querySelectorAll('p')].map((line) => line.textContent).filter((text) => / controls (Show|Automation)$/.test(text ?? ''));
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const integrations = { renderBindingsBadge: () => null, renderActionsMenu: () => null };

function Bin({ children, mode = 'list' }: PropsWithChildren<{ mode?: 'grid' | 'list' }>) {
  return <ConfirmProvider><BinControlsProvider searchValue="" onSearchChange={() => {}} viewMode={mode} onViewModeChange={() => {}} grid={null}>{children}</BinControlsProvider></ConfirmProvider>;
}
function expectNothingLive() {
  for (const [name, spy] of Object.entries(live)) expect(spy, name).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  fixture.isRunning = false;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
  useSessionStore.setState({ session: session() });
});
afterEach(() => {
  cleanup();
  useSessionStore.setState({ session: SESSION_OFF });
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
});

const CLEARS = ['Clear all layers', 'Clear media layer', 'Clear video layer', 'Clear content layer', 'Clear overlays', 'Clear audio'];

describe('Show controls held by another operator', () => {
  it('disables every clear, names the owner, and frees them with the role', () => {
    render(<ConfirmProvider><ProgramPanel /></ConfirmProvider>);
    for (const name of CLEARS) expect(button(name).disabled, name).toBe(true);
    expect(lockLines()).toEqual(['Ana controls Show']);
    use(session(['show']));
    for (const name of CLEARS) expect(button(name).disabled, name).toBe(false);
    expect(lockLines()).toEqual([]);
    use(session(['show'], { connection: 'reconnecting' }));
    expect(button('Clear all layers').disabled).toBe(true);
    expect(screen.getByText('Reconnecting to the host')).toBeTruthy();
    use(SESSION_OFF);
    expect(button('Clear all layers').disabled).toBe(false);
  });

  it('selects an overlay without showing it', () => {
    render(<ConfirmProvider><ProgramPanel /></ConfirmProvider>);
    const tile = () => screen.getByText('Lower third').closest<HTMLElement>('[data-shortcut-id], [role="button"], [tabindex]')!;
    fireEvent.click(screen.getByText('Lower third'));
    fireEvent.click(tile());
    expectNothingLive();
    use(session(['show']));
    fireEvent.click(tile());
    expect(live.activateOverlay).toHaveBeenCalledWith('Lower third');
  });

  it('keeps the stage on the output while a stage is prepared', async () => {
    render(<ConfirmProvider><ProgramPanel /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Stage' }));
    fireEvent.click(screen.getByText('Main stage'));
    await act(async () => { fireEvent.click(button('Add stage')); });
    expect(open.createStage).toHaveBeenCalledOnce();
    expect(open.setMode).toHaveBeenCalledWith('stage-editor');
    expectNothingLive();
  });

  it('locks running timers and leaves creating them open', () => {
    render(<ConfirmProvider><ProgramPanel /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Timers' }));
    const row = screen.getByRole('group', { name: 'Countdown' });
    expect(within(row).getByRole<HTMLButtonElement>('button', { name: 'Start' }).disabled).toBe(true);
    expect(within(row).getByRole<HTMLButtonElement>('button', { name: 'Reset' }).disabled).toBe(true);
    row.focus();
    fireEvent.keyDown(row, { key: ' ' });
    fireEvent.click(button('Add timer'));
    expect(open.createTimer).toHaveBeenCalledOnce();
    expectNothingLive();
    use(session(['show']));
    fireEvent.keyDown(row, { key: ' ' });
    expect(live.toggle).toHaveBeenCalledWith('count');
  });

  it.each([['image', 'Photo', 'setMediaLayer'], ['video', 'Clip', 'armVideo']] as const)('selects %s media without putting it on the output', (kind, name, action) => {
    for (const mode of ['list', 'grid'] as const) {
      use(session());
      vi.clearAllMocks();
      const view = render(<Bin mode={mode}><MediaBinPanel binKind={kind} /></Bin>);
      fireEvent.click(screen.getByText(name));
      expectNothingLive();
      use(session(['show']));
      fireEvent.click(screen.getByText(name));
      expect(live[action]).toHaveBeenCalledWith(name);
      view.unmount();
    }
  });

  it('selects audio without arming it', () => {
    render(<Bin><AudioBinPanel /></Bin>);
    fireEvent.click(screen.getByText('Song'));
    expectNothingLive();
    use(session(['show']));
    fireEvent.click(screen.getByText('Song'));
    expect(live.armAudio).toHaveBeenCalledWith('Song');
  });

  it('locks the transport, its shortcuts, its scrubber and the markers that turn slides', () => {
    render(<AudioTransportControls />);
    for (const name of ['Pause', 'Loop audio', 'Stop audio', 'Mute audio', 'Synced', 'Add marker', 'More']) expect(button(name).disabled, name).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('slider', { name: 'Audio scrubber' }).disabled).toBe(true);
    const region = screen.getByRole('region', { name: 'Audio transport' });
    region.focus();
    for (const key of [' ', 'l', 'u', 'ArrowLeft', 'm']) fireEvent.keyDown(region, { key });
    fireEvent.click(screen.getByRole('button', { name: /^Marker 1/ }));
    expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Marker 1 time in seconds' }).disabled).toBe(true);
    expect(button('Remove marker').disabled).toBe(true);
    expectNothingLive();
    use(session(['show']));
    fireEvent.keyDown(region, { key: ' ' });
    expect(live.togglePlayback).toHaveBeenCalledOnce();
  });

  it.each(['single-grid', 'single-list'] as const)('selects and browses a clicked slide in the %s', (variant) => {
    render(<ConfirmProvider><SlideBrowserContent variant={variant} integrations={integrations} /></ConfirmProvider>);
    const slide = () => screen.getByText('2').closest<HTMLElement>('[role="button"]')!;
    fireEvent.click(slide());
    expect(open.browse).toHaveBeenCalledWith(1);
    expectNothingLive();
    use(session(['show']));
    fireEvent.click(slide());
    expect(live.activateSlide).toHaveBeenCalledWith(1);
  });
});

describe('Automation controls held by another operator', () => {
  it('locks running and stopping in the editor', () => {
    const view = render(<RunControls />);
    expect(button('Run now').disabled).toBe(true);
    fixture.isRunning = true;
    view.rerender(<RunControls />);
    expect(button('Revert').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(true);
    use(session(['automation']));
    fireEvent.click(button('Cancel'));
    expect(live.stopAutomation).toHaveBeenCalledWith('demo', 'cancel');
  });

  it('locks Run now in the menu and leaves editing open', async () => {
    const automation = { id: 'demo', name: 'Demo', steps: [] } as unknown as Automation;
    render(<AutomationCard automation={automation} isSelected={false} runsOnStartup={false} onSelect={() => {}} onOpen={open.openAutomation}
      onRunAutomation={live.runAutomation} onDeleteAutomation={async () => {}} onDuplicateAutomation={() => {}} onToggleRunOnStartup={async () => {}} onRename={() => {}} />);
    fireEvent.contextMenu(screen.getByText('Demo'), { clientX: 5, clientY: 5 });
    const menu = await screen.findByRole('menu');
    const run = within(menu).getByRole('menuitem', { name: 'Run now' });
    expect(run.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(run);
    expectNothingLive();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
    expect(open.openAutomation).toHaveBeenCalledWith('demo');
  });

  it('says who controls automations and locks cancelling them all', async () => {
    render(<ConfirmProvider><ProgramPanel /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Automations' }));
    expect(lockLines()).toContain('Ana controls Automation');
    fireEvent.click(button('More actions'));
    const item = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Cancel active automations' });
    expect(item.getAttribute('aria-disabled')).toBe('true');
  });

  it('leaves everything open to an operator who holds every role', () => {
    use(session(ALL));
    render(<ConfirmProvider><ProgramPanel /></ConfirmProvider>);
    expect(lockLines()).toEqual([]);
    fireEvent.click(button('Clear media layer'));
    expect(live.clearLayer).toHaveBeenCalledWith('media');
  });
});
