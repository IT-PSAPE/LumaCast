// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { markErrorShown } from '../../../apps/cast/renderer/runtime/readable-error';
import { act, cleanup, configure, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset, Overlay, Stage } from '@lumacast/composition';
import type { EditorThemeSource } from '@lumacast/canvas';
import { ConfirmProvider } from '@lumacast/ui';
import { BinControlsProvider, BinControlsSearchField } from '@renderer/components/controls/bin-controls';
import { AudioBinPanel } from '@renderer/features/assets/audio/audio-bin-panel';
import { AudioRow } from '@renderer/features/assets/audio/audio-row-body';
import { MediaBinPanel } from '@renderer/features/assets/media/media-bin-panel';
import { MediaBinItem } from '@renderer/features/assets/media/media-bin-item';
import { OverlayBinPanel } from '@renderer/features/assets/overlays/overlay-bin-panel';
import { OverlayCard } from '@renderer/features/assets/overlays/overlay-card-body';
import { OverlaySettingsPanel } from '@renderer/features/assets/overlays/overlay-settings-panel';
import { StageBinPanel } from '@renderer/features/assets/stages/stage-bin-panel';
import { StageCard } from '@renderer/features/assets/stages/stage-card-body';
import { ThemeBinPanel } from '@renderer/features/assets/themes/theme-bin-panel';
import { ThemeBinItem } from '@renderer/features/assets/themes/theme-bin-item';
import { useMediaBinSort, useAudioBinSort, useThemeBinSort } from '@renderer/hooks/use-bin-sort';
import { runFocusedMenuCommand } from '@renderer/utils/focused-menu-actions';

const state = vi.hoisted(() => ({
  project: { mediaAssets: [] as MediaAsset[], stages: [] as Stage[], lyrics: [] as { id: string; title: string }[], presentations: [] as { id: string; title: string }[] },
  audio: { audioAssets: [] as MediaAsset[], currentAudioAssetId: null as string | null, armAudio: vi.fn() },
  media: { mediaLayerAssetId: null as string | null, videoLayerAssetId: null as string | null, setMediaLayerAsset: vi.fn() },
  video: { armVideo: vi.fn() },
  overlayPlayback: { activeOverlayIds: [] as string[], activateOverlay: vi.fn() },
  stagePlayback: { currentStageId: null as string | null, setCurrentStageId: vi.fn() },
  overlay: { overlays: [] as Overlay[], setCurrentOverlayId: vi.fn(), deleteOverlay: vi.fn(async (_id: string) => {}), duplicateOverlay: vi.fn(async (_id: string) => {}), updateOverlayDraft: vi.fn() },
  stage: { setCurrentStageId: vi.fn(), deleteStage: vi.fn(async (_id: string) => {}), duplicateStage: vi.fn(async (_id: string) => {}), updateStageDraft: vi.fn() },
  theme: {
    themesByType: { lyric: [] as EditorThemeSource[], presentation: [] as EditorThemeSource[] },
    createTheme: vi.fn(), deleteTheme: vi.fn(), duplicateTheme: vi.fn(), renameTheme: vi.fn(), applyThemeToTarget: vi.fn(async () => {}),
  },
  navigation: { currentItemRef: null as { type: string; id: string } | null },
  workbench: {
    state: { programMode: 'single', programSingleSurface: 'preview', overlayDefaults: { animationKind: 'fade', durationMs: 300, autoClearDurationMs: null as number | null } },
    actions: { setProgramSingleSurface: vi.fn(), setWorkbenchMode: vi.fn(), updateOverlayDefaults: vi.fn() },
  },
  cast: { setStatusText: vi.fn(), mutatePatch: vi.fn(async (action: () => Promise<unknown>) => action()), applyPatchLocally: vi.fn(async () => {}) },
  elements: { deleteMedia: vi.fn(async (_id: string) => {}) },
  api: { chooseImportReplacementMediaPath: vi.fn(async (): Promise<string | null> => null), updateMediaAssetSrc: vi.fn(async () => ({})), ensureMediaDerivative: vi.fn(async () => ({ status: 'ready' })) },
}));

const initialAsyncTimeout = getConfig().asyncUtilTimeout;
configure({ asyncUtilTimeout: 5000 });
afterAll(() => configure({ asyncUtilTimeout: initialAsyncTimeout }));

vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => state.project }));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => state.cast }));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({ useElements: () => state.elements, useElementActions: () => state.elements }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => state.workbench }));
vi.mock('@renderer/contexts/navigation-context', () => ({ useNavigation: () => state.navigation, useNavigationActions: () => state.navigation }));
vi.mock('@renderer/contexts/asset-editor/asset-editor-context', () => ({
  useOverlayEditor: () => state.overlay,
  useStageEditor: () => state.stage,
  useThemeEditor: () => state.theme,
}));
vi.mock('@renderer/contexts/playback/playback-context', () => ({
  useAudio: () => state.audio,
  useVideo: () => state.video,
  usePresentationMediaLayer: () => state.media,
  usePresentationOverlayLayer: () => state.overlayPlayback,
  useStagePlayback: () => state.stagePlayback,
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: state.api, reportCastError: reported }));
const reported = vi.hoisted(() => vi.fn());
// jsdom has no viewport geometry. Keep collection grouping and render each virtual row.
vi.mock('@renderer/components/layout/virtualized-list', () => ({
  VirtualizedList: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));

class Observer {
  static instances: Observer[] = [];
  constructor(private callback: IntersectionObserverCallback, readonly options?: IntersectionObserverInit) {
    Observer.instances.push(this);
  }
  intersect(isIntersecting: boolean) {
    this.callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

function media(id: string, type: MediaAsset['type'], updatedAt = '2026-01-01'): MediaAsset {
  return { id, name: id, type, src: `cast-media://${id}`, thumbnailSrc: `thumb:${id}`, width: 1920, height: 1080, duration: null, codec: null, order: 0, createdAt: '2025-01-01', updatedAt };
}

function overlay(id: string): Overlay {
  return { id, slideId: id, name: id, enabled: true, order: 0, elements: [], animation: { kind: 'none', durationMs: 0 }, createdAt: '2025', updatedAt: '2026' };
}

function stage(id: string): Stage {
  return { id, slideId: id, name: id, width: 1920, height: 1080, elements: [], order: 0, createdAt: '2025', updatedAt: '2026' };
}

function theme(id: string): EditorThemeSource {
  return { ...stage(id) };
}

function Shell({ children, mode = 'list', search = '', controls = false, onImport }: PropsWithChildren<{ mode?: 'grid' | 'list'; search?: string; controls?: boolean; onImport?: () => void }>) {
  return <ConfirmProvider><BinControlsProvider searchValue={search} onSearchChange={vi.fn()} viewMode={mode} onViewModeChange={vi.fn()} onImport={onImport} grid={{ value: 2, min: 1, max: 8, onChange: vi.fn() }}>{controls && <BinControlsSearchField placeholder="Search" />}{children}</BinControlsProvider></ConfirmProvider>;
}

async function menuFor(target: HTMLElement) {
  fireEvent.contextMenu(target, { clientX: 30, clientY: 30 });
  return screen.findByRole('menu');
}

async function chooseMenu(target: HTMLElement, name: string) {
  const menu = await menuFor(target);
  fireEvent.click(within(menu).getByRole('menuitem', { name }));
}

async function confirmDelete() {
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  Observer.instances = [];
  vi.stubGlobal('IntersectionObserver', Observer);
  vi.stubGlobal('ResizeObserver', Observer);
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
  state.project.mediaAssets = [];
  state.project.stages = [];
  state.project.lyrics = [];
  state.project.presentations = [];
  state.audio.audioAssets = [];
  state.audio.currentAudioAssetId = null;
  state.overlay.overlays = [];
  state.theme.themesByType = { lyric: [], presentation: [] };
  state.navigation.currentItemRef = null;
  state.stagePlayback.currentStageId = null;
  state.workbench.state.programMode = 'single';
  state.workbench.state.programSingleSurface = 'preview';
  state.workbench.state.overlayDefaults = { animationKind: 'fade', durationMs: 300, autoClearDurationMs: null };
  state.api.chooseImportReplacementMediaPath.mockReset().mockResolvedValue(null);
  state.cast.mutatePatch.mockImplementation(async (action) => action());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
});

describe('media collection', { timeout: 30000 }, () => {
  it('focuses search, imports only with the exact chord, and toggles selection without assigning media', async () => {
    state.project.mediaAssets = [media('First', 'image'), media('Second', 'image')];
    const onImport = vi.fn();
    render(<Shell controls onImport={onImport}><MediaBinPanel binKind="image" /></Shell>);
    const first = screen.getByRole('button', { name: /First/ });
    const second = screen.getByRole('button', { name: /Second/ });
    fireEvent.keyDown(first, { key: 'f', ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search' }));
    fireEvent.keyDown(first, { key: 'i', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(first, { key: 'i', ctrlKey: true, repeat: true });
    expect(onImport).not.toHaveBeenCalled();
    fireEvent.keyDown(first, { key: 'i', ctrlKey: true });
    expect(onImport).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(first, { key: ' ', shiftKey: true });
    fireEvent.keyDown(second, { key: ' ', shiftKey: true });
    expect(state.media.setMediaLayerAsset).not.toHaveBeenCalled();
    fireEvent.keyDown(second, { key: 'Delete' });
    expect(await screen.findByRole('alertdialog', { name: 'Delete 2 media files?' })).toBeTruthy();
  });

  it('filters and sorts images, assigns a layer, and deletes a multi-selection with confirmation', async () => {
    const a = media('Alpha', 'image', '2025');
    const b = media('Beta', 'image', '2026');
    state.project.mediaAssets = [a, media('Clip', 'video'), b];
    render(<Shell><MediaBinPanel binKind="image" /></Shell>);
    const beta = screen.getByRole('button', { name: /Beta/ });
    const alpha = screen.getByRole('button', { name: /Alpha/ });
    expect(screen.queryByText('Clip')).toBeNull();
    expect(beta.compareDocumentPosition(alpha) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(beta);
    expect(state.media.setMediaLayerAsset).toHaveBeenCalledWith('Beta');
    fireEvent.click(alpha, { ctrlKey: true });
    expect(state.media.setMediaLayerAsset).toHaveBeenCalledTimes(1);
    await chooseMenu(alpha, 'Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete 2 media files?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(state.elements.deleteMedia).not.toHaveBeenCalled();
    await chooseMenu(beta, 'Delete');
    await confirmDelete();
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledTimes(2));
    expect(state.elements.deleteMedia.mock.calls.map(([id]) => id)).toEqual(['Beta', 'Alpha']);
    expect(state.cast.setStatusText).toHaveBeenCalledWith('Deleted 2 media files');
  });

  it('arms video and switches the single program surface in grid and list views', () => {
    state.project.mediaAssets = [media('Clip', 'video')];
    const view = render(<Shell mode="grid"><MediaBinPanel binKind="video" /></Shell>);
    fireEvent.click(screen.getByRole('button', { name: /Clip/ }));
    expect(state.workbench.actions.setProgramSingleSurface).toHaveBeenCalledWith('program');
    expect(state.video.armVideo).toHaveBeenCalledWith('Clip');
    state.workbench.state.programSingleSurface = 'program';
    view.rerender(<Shell mode="list"><MediaBinPanel binKind="video" /></Shell>);
    fireEvent.click(screen.getByRole('button', { name: /Clip/ }));
    expect(state.video.armVideo).toHaveBeenCalledTimes(2);
    expect(state.workbench.actions.setProgramSingleSurface).toHaveBeenCalledTimes(1);
  });

  it('replaces a source through the import capability and handles cancellation and failure', async () => {
    state.project.mediaAssets = [media('Photo', 'image')];
    render(<Shell mode="grid"><MediaBinPanel binKind="image" /></Shell>);
    const photo = screen.getByRole('button', { name: /Photo/ });
    await chooseMenu(photo.parentElement!, 'Replace source…');
    expect(state.api.updateMediaAssetSrc).not.toHaveBeenCalled();
    state.api.chooseImportReplacementMediaPath.mockResolvedValueOnce('/tmp/New Photo.png');
    await chooseMenu(photo.parentElement!, 'Replace source…');
    await waitFor(() => expect(state.api.updateMediaAssetSrc).toHaveBeenCalledWith('Photo', 'cast-media://%2Ftmp%2FNew%20Photo.png'));
    expect(state.cast.setStatusText).toHaveBeenCalledWith('Replaced source for Photo');
    state.cast.mutatePatch.mockRejectedValueOnce(new Error('Source unavailable'));
    state.api.chooseImportReplacementMediaPath.mockResolvedValueOnce('/tmp/missing.png');
    await chooseMenu(photo.parentElement!, 'Replace source…');
    await waitFor(() => expect(state.cast.mutatePatch).toHaveBeenCalledTimes(2));
    expect(state.cast.setStatusText).toHaveBeenCalledTimes(1);
    state.api.chooseImportReplacementMediaPath.mockRejectedValueOnce(new Error('Dialog unavailable'));
    await chooseMenu(photo.parentElement!, 'Replace source…');
    await waitFor(() => expect(reported).toHaveBeenCalledWith('Choose a replacement', new Error('Dialog unavailable')));
  });

  it('supports direct item deletion and ignores modified shortcuts in a row', async () => {
    const item = media('Photo', 'image');
    render(<ConfirmProvider><MediaBinItem mode="list" asset={item} isActive={false} onAssignLayer={vi.fn()} onArmVideo={vi.fn()} /></ConfirmProvider>);
    const row = screen.getByRole('button', { name: /Photo/ });
    fireEvent.keyDown(row, { key: 'Backspace', shiftKey: true });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.keyDown(row, { key: 'Delete' });
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete "Photo"?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(state.elements.deleteMedia).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: 'Backspace' });
    await confirmDelete();
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledWith('Photo'));
  });

  it('filters the audio bin, arms audio, and confirms batch removal', async () => {
    state.audio.audioAssets = [media('Ambient', 'audio'), media('Intro', 'audio')];
    render(<Shell search="ambient"><AudioBinPanel /></Shell>);
    expect(screen.queryByText('Intro')).toBeNull();
    const row = screen.getByRole('button', { name: /Ambient/ });
    fireEvent.click(row);
    expect(state.audio.armAudio).toHaveBeenCalledWith('Ambient');
    fireEvent.keyDown(row, { key: 'Delete' });
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete "Ambient"?' });
    expect(within(dialog).getByText('This audio will be permanently removed.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledWith('Ambient'));
  });

  it('shows the audio empty state and handles select all and escape', async () => {
    const view = render(<Shell><AudioBinPanel /></Shell>);
    expect(screen.getByText('No audio files')).toBeTruthy();
    state.audio.audioAssets = [media('One', 'audio'), media('Two', 'audio')];
    view.rerender(<Shell><AudioBinPanel /></Shell>);
    const first = screen.getByRole('button', { name: /One/ });
    fireEvent.keyDown(first, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(first, { key: 'Escape' });
    fireEvent.keyDown(first, { key: 'Delete' });
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete "One"?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  });
});

describe('overlay collection', { timeout: 30000 }, () => {
  it('routes panel and native menu actions to the focused selection', async () => {
    state.overlay.overlays = [overlay('Lower third')];
    state.project.stages = [stage('Main stage')];
    render(<Shell mode="grid"><OverlayBinPanel /><StageBinPanel /></Shell>);
    const tile = screen.getByRole('button', { name: /Lower third/ });
    const overlayPanel = screen.getByRole('region', { name: 'Overlays' });
    fireEvent.keyDown(tile, { key: ' ', shiftKey: true });
    act(() => overlayPanel.focus());
    expect(document.activeElement).toBe(overlayPanel);
    expect(overlayPanel.className).not.toMatch(/focus-visible:(?:outline|ring)/);
    fireEvent.keyDown(overlayPanel, { key: 'F2' });
    const input = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.keyDown(input, { key: 'Escape' });
    const stageTile = screen.getByRole('button', { name: /Main stage/ });
    act(() => stageTile.focus());
    await act(async () => { expect(await runFocusedMenuCommand(stageTile, 'edit.duplicate')).toBe(true); });
    expect(state.stage.duplicateStage).toHaveBeenCalledWith('Main stage');
    expect(state.overlay.duplicateOverlay).not.toHaveBeenCalled();
  });

  it('renames and duplicates the focused overlay with exact shortcuts', async () => {
    state.overlay.overlays = [overlay('Lower third')];
    render(<Shell mode="grid"><OverlayBinPanel /></Shell>);
    const tile = screen.getByRole('button', { name: /Lower third/ });
    fireEvent.keyDown(tile, { key: 'F2', shiftKey: true });
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.keyDown(tile, { key: 'F2' });
    const input = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.keyDown(tile, { key: 'd', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(tile, { key: 'd', ctrlKey: true, metaKey: true });
    fireEvent.keyDown(tile, { key: 'd', ctrlKey: true, repeat: true });
    expect(state.overlay.duplicateOverlay).not.toHaveBeenCalled();
    fireEvent.keyDown(tile, { key: 'd', ctrlKey: true });
    await waitFor(() => expect(state.overlay.duplicateOverlay).toHaveBeenCalledWith('Lower third'));
    expect(state.overlayPlayback.activateOverlay).not.toHaveBeenCalled();
  });

  it('activates and edits overlays, renames from the menu, and duplicates a selection', async () => {
    state.overlay.overlays = [overlay('Lower third'), overlay('Logo')];
    const view = render(<Shell mode="grid"><OverlayBinPanel /></Shell>);
    const lower = screen.getByRole('button', { name: /Lower third/ });
    const logo = screen.getByRole('button', { name: /Logo/ });
    fireEvent.click(lower);
    expect(state.overlay.setCurrentOverlayId).toHaveBeenCalledWith('Lower third');
    expect(state.overlayPlayback.activateOverlay).toHaveBeenCalledWith('Lower third');
    fireEvent.click(logo, { shiftKey: true });
    expect(state.overlayPlayback.activateOverlay).toHaveBeenCalledTimes(1);
    await chooseMenu(lower.parentElement!, 'Duplicate');
    await waitFor(() => expect(state.overlay.duplicateOverlay).toHaveBeenCalledTimes(2));
    expect(state.overlay.duplicateOverlay.mock.calls.map(([id]) => id)).toEqual(['Lower third', 'Logo']);
    await chooseMenu(logo.parentElement!, 'Rename');
    const name = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: '  Brand  ' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(state.overlay.updateOverlayDraft).toHaveBeenCalledWith({ id: 'Logo', name: 'Brand' });
    fireEvent.doubleClick(lower);
    expect(state.workbench.actions.setWorkbenchMode).toHaveBeenCalledWith('overlay-editor');
    view.rerender(<Shell mode="list" search="Logo"><OverlayBinPanel /></Shell>);
    expect(screen.queryByText('Lower third')).toBeNull();
  });

  it('confirms removal of selected overlays and can cancel', async () => {
    state.overlay.overlays = [overlay('First'), overlay('Second')];
    render(<Shell><OverlayBinPanel /></Shell>);
    const first = screen.getByRole('button', { name: /First/ });
    const second = screen.getByRole('button', { name: /Second/ });
    fireEvent.click(first);
    fireEvent.click(second, { ctrlKey: true });
    await chooseMenu(second.parentElement!, 'Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete 2 overlays?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(state.overlay.deleteOverlay).not.toHaveBeenCalled();
    await chooseMenu(first.parentElement!, 'Delete');
    await confirmDelete();
    await waitFor(() => expect(state.overlay.deleteOverlay).toHaveBeenCalledTimes(2));
  });

  it('validates and rounds overlay defaults and restores invalid drafts', async () => {
    render(<Shell><OverlaySettingsPanel /></Shell>);
    const duration = screen.getByLabelText('Transition duration (ms)');
    const autoClear = screen.getByLabelText('Auto-clear after (ms)');
    fireEvent.change(duration, { target: { value: '345.6' } });
    fireEvent.blur(duration);
    expect(state.workbench.actions.updateOverlayDefaults).toHaveBeenCalledWith({ durationMs: 346 });
    fireEvent.change(duration, { target: { value: '-1' } });
    fireEvent.blur(duration);
    expect((duration as HTMLInputElement).value).toBe('300');
    fireEvent.change(autoClear, { target: { value: '100.4' } });
    fireEvent.blur(autoClear);
    expect(state.workbench.actions.updateOverlayDefaults).toHaveBeenCalledWith({ autoClearDurationMs: 100 });
    fireEvent.change(autoClear, { target: { value: '' } });
    fireEvent.blur(autoClear);
    expect(state.workbench.actions.updateOverlayDefaults).toHaveBeenCalledWith({ autoClearDurationMs: null });
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Animation' }), { key: 'ArrowDown' });
    const option = await screen.findByRole('option', { name: 'Pulse' });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
    expect(state.workbench.actions.updateOverlayDefaults).toHaveBeenCalledWith({ animationKind: 'pulse' });
  });
});

describe('stage collection', { timeout: 30000 }, () => {
  it('clears the live stage from its tile and opens the editor on double-click', () => {
    state.project.stages = [stage('Main stage')];
    state.stagePlayback.currentStageId = 'Main stage';
    render(<Shell mode="grid"><StageBinPanel /></Shell>);
    expect(screen.queryByRole('button', { name: 'Clear stage' })).toBeNull();
    const tile = screen.getByRole('button', { name: /Main stage/ });
    fireEvent.click(tile);
    expect(state.stagePlayback.setCurrentStageId).toHaveBeenCalledWith(null);
    fireEvent.doubleClick(tile);
    expect(state.stage.setCurrentStageId).toHaveBeenCalledWith('Main stage');
    expect(state.stagePlayback.setCurrentStageId).toHaveBeenCalledWith('Main stage');
    expect(state.workbench.actions.setWorkbenchMode).toHaveBeenCalledWith('stage-editor');
  });

  it('renames, duplicates and removes a stage from its context menu', async () => {
    state.project.stages = [stage('Stage A')];
    render(<Shell><StageBinPanel /></Shell>);
    const tile = screen.getByRole('button', { name: /Stage A/ });
    await chooseMenu(tile.parentElement!, 'Rename');
    const input = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: 'Stage B' } });
    fireEvent.blur(input);
    expect(state.stage.updateStageDraft).toHaveBeenCalledWith({ id: 'Stage A', name: 'Stage B' });
    await chooseMenu(tile.parentElement!, 'Duplicate');
    await waitFor(() => expect(state.stage.duplicateStage).toHaveBeenCalledWith('Stage A'));
    await chooseMenu(tile.parentElement!, 'Delete');
    await confirmDelete();
    await waitFor(() => expect(state.stage.deleteStage).toHaveBeenCalledWith('Stage A'));
  });
});

describe('theme collection', { timeout: 30000 }, () => {
  it('creates missing themes and applies only the current item family', async () => {
    const view = render(<Shell mode="grid"><ThemeBinPanel /></Shell>);
    fireEvent.click(screen.getByRole('button', { name: 'Create lyric theme' }));
    expect(state.theme.createTheme).toHaveBeenCalledWith('lyric');
    expect(state.workbench.actions.setWorkbenchMode).toHaveBeenCalledWith('theme-editor');
    state.theme.themesByType = { lyric: [theme('Lyric style')], presentation: [theme('Deck style')] };
    state.navigation.currentItemRef = { type: 'lyric', id: 'lyric-1' };
    view.rerender(<Shell mode="grid"><ThemeBinPanel /></Shell>);
    fireEvent.click(screen.getByRole('button', { name: /Deck style/ }));
    expect(state.theme.applyThemeToTarget).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Lyric style/ }));
    expect(state.theme.applyThemeToTarget).toHaveBeenCalledWith('Lyric style', { type: 'item', itemRef: { type: 'lyric', id: 'lyric-1' } });
    state.theme.applyThemeToTarget.mockRejectedValueOnce(new Error('Item removed'));
    fireEvent.click(screen.getByRole('button', { name: /Lyric style/ }));
    await waitFor(() => expect(state.cast.setStatusText).toHaveBeenCalledWith('Failed to apply theme: Item removed'));
    state.cast.setStatusText.mockClear();
    const shown = new Error('Disk full');
    markErrorShown(shown);
    state.theme.applyThemeToTarget.mockRejectedValueOnce(shown);
    fireEvent.click(screen.getByRole('button', { name: /Lyric style/ }));
    await waitFor(() => expect(state.theme.applyThemeToTarget).toHaveBeenCalledTimes(3));
    expect(state.cast.setStatusText).not.toHaveBeenCalled();
  });

  it('renames and removes themes across list and grid views', async () => {
    state.theme.themesByType = { lyric: [theme('Lyric style')], presentation: [theme('Deck style')] };
    const view = render(<Shell mode="list"><ThemeBinPanel /></Shell>);
    const lyric = screen.getByText('Lyric style').closest('[role="button"]') as HTMLElement;
    await chooseMenu(lyric, 'Rename');
    const input = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: 'Revised' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(state.theme.renameTheme).toHaveBeenCalledWith('Lyric style', 'Revised');
    fireEvent.click(lyric);
    const deck = screen.getByText('Deck style').closest('[role="button"]') as HTMLElement;
    fireEvent.click(deck, { metaKey: true });
    await chooseMenu(deck, 'Duplicate');
    await waitFor(() => expect(state.theme.duplicateTheme).toHaveBeenCalledTimes(2));
    await chooseMenu(lyric, 'Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete 2 themes?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(state.theme.deleteTheme).toHaveBeenCalledTimes(2));
    view.rerender(<Shell mode="grid" search="Deck"><ThemeBinPanel /></Shell>);
    expect(screen.queryByText('Lyric style')).toBeNull();
    expect(screen.getByText('Deck style')).toBeTruthy();
  });
});

describe('collection actions and lifecycle', { timeout: 30000 }, () => {
  it('loads and releases audio previews as rows enter and leave the viewport', async () => {
    const arm = vi.fn();
    render(<ConfirmProvider><AudioRow asset={media('Ambient', 'audio')} isActive={false} onArm={arm} /></ConfirmProvider>);
    const row = screen.getByRole('button', { name: /Ambient/ });
    expect(state.api.ensureMediaDerivative).not.toHaveBeenCalled();
    const mount = Observer.instances.find((observer) => observer.options?.rootMargin === '240px')!;
    const release = Observer.instances.find((observer) => observer.options?.rootMargin === '1200px')!;
    act(() => mount.intersect(true));
    await waitFor(() => expect(state.api.ensureMediaDerivative).toHaveBeenCalledWith('Ambient'));
    act(() => release.intersect(false));
    fireEvent.click(row);
    expect(arm).toHaveBeenCalledWith('Ambient');
    fireEvent.keyDown(row, { key: 'Delete' });
    await confirmDelete();
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledWith('Ambient'));
  });

  it('handles grid selection, deletion and missing previews for media', async () => {
    const item = media('Photo', 'image');
    const choose = vi.fn(() => true);
    const assign = vi.fn();
    const view = render(<ConfirmProvider><MediaBinItem mode="grid" asset={item} isActive={false} onAssignLayer={assign} onArmVideo={vi.fn()} onSelectionClick={choose} /></ConfirmProvider>);
    const tile = screen.getByRole('button', { name: /Photo/ });
    fireEvent.click(tile, { shiftKey: true });
    expect(choose).toHaveBeenCalledWith('Photo', expect.objectContaining({ shiftKey: true }));
    expect(assign).not.toHaveBeenCalled();
    const preview = screen.getByRole('img', { name: 'Photo' });
    fireEvent.error(preview);
    expect(screen.getByText('Missing media')).toBeTruthy();
    view.rerender(<ConfirmProvider><MediaBinItem mode="grid" asset={{ ...item, thumbnailSrc: 'thumb:new' }} isActive onAssignLayer={assign} onArmVideo={vi.fn()} /></ConfirmProvider>);
    expect(screen.getByRole('img', { name: 'Photo' }).getAttribute('src')).toBe('thumb:new');
    await chooseMenu(tile.parentElement!, 'Delete');
    await confirmDelete();
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledWith('Photo'));
  });

  it('stops a batch after a failed deletion without reporting all files deleted', async () => {
    state.project.mediaAssets = [media('First', 'image'), media('Second', 'image'), media('Third', 'image')];
    state.elements.deleteMedia.mockReset().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Unavailable'));
    render(<Shell><MediaBinPanel binKind="image" /></Shell>);
    const first = screen.getByRole('button', { name: /First/ });
    fireEvent.keyDown(first, { key: 'a', ctrlKey: true });
    await chooseMenu(first, 'Delete');
    await confirmDelete();
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledTimes(2));
    expect(state.cast.setStatusText).toHaveBeenCalledWith('Deleted First');
    expect(state.cast.setStatusText).not.toHaveBeenCalledWith('Deleted 3 media files');
    state.elements.deleteMedia.mockReset().mockResolvedValue(undefined);
  });

  it('supports standalone overlay and stage cards with confirmed deletion', async () => {
    const onActivate = vi.fn();
    const onEdit = vi.fn();
    const view = render(<ConfirmProvider><OverlayCard overlay={overlay('Overlay')} isActive={false} onActivate={onActivate} onEdit={onEdit} setWorkbenchMode={vi.fn()} /></ConfirmProvider>);
    const tile = screen.getByRole('button', { name: /Overlay/ });
    fireEvent.click(tile, { ctrlKey: true });
    expect(onActivate).toHaveBeenCalledWith('Overlay');
    await chooseMenu(tile.parentElement!, 'Duplicate');
    await waitFor(() => expect(state.overlay.duplicateOverlay).toHaveBeenCalledWith('Overlay'));
    await chooseMenu(tile.parentElement!, 'Delete');
    await confirmDelete();
    await waitFor(() => expect(state.overlay.deleteOverlay).toHaveBeenCalledWith('Overlay'));
    view.rerender(<ConfirmProvider><StageCard stage={stage('Stage')} isActive={false} onActivate={onActivate} onEdit={onEdit} /></ConfirmProvider>);
    const stageTile = screen.getByRole('button', { name: /Stage/ });
    fireEvent.click(stageTile);
    expect(onActivate).toHaveBeenCalledWith('Stage');
    await chooseMenu(stageTile.parentElement!, 'Edit');
    expect(onEdit).toHaveBeenCalledWith('Stage');
    await chooseMenu(stageTile.parentElement!, 'Duplicate');
    await waitFor(() => expect(state.stage.duplicateStage).toHaveBeenCalledWith('Stage'));
    await chooseMenu(stageTile.parentElement!, 'Delete');
    await confirmDelete();
    await waitFor(() => expect(state.stage.deleteStage).toHaveBeenCalledWith('Stage'));
  });

  it('supports standalone theme cards and rejects unavailable quick-apply targets', async () => {
    const item = theme('Style');
    const onApply = vi.fn();
    const view = render(<ConfirmProvider><ThemeBinItem mode="grid" theme={item} themeType="lyric" onApply={onApply} /></ConfirmProvider>);
    const tile = screen.getByRole('button', { name: /Style/ });
    fireEvent.click(tile);
    expect(onApply).toHaveBeenCalledWith(item);
    const menu = await menuFor(tile.parentElement!);
    const apply = within(menu).getByRole('menuitem', { name: 'Apply to' });
    expect(apply.getAttribute('aria-disabled') === 'true' || apply.hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete "Style"?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(state.theme.deleteTheme).not.toHaveBeenCalled();
    view.rerender(<ConfirmProvider><ThemeBinItem mode="list" theme={item} themeType="lyric" onApply={onApply} /></ConfirmProvider>);
    const row = screen.getByText('Style').closest('[role="button"]') as HTMLElement;
    await chooseMenu(row, 'Duplicate');
    await waitFor(() => expect(state.theme.duplicateTheme).toHaveBeenCalledWith('Style'));
    await chooseMenu(row, 'Delete');
    await confirmDelete();
    await waitFor(() => expect(state.theme.deleteTheme).toHaveBeenCalledWith('Style'));
  });

  it('sorts each collection by the chosen key and direction', () => {
    state.project.mediaAssets = [media('Zebra', 'image', '2025'), media('Apple', 'image', '2026')];
    state.audio.audioAssets = [media('Zebra audio', 'audio', '2025'), media('Apple audio', 'audio', '2026')];
    state.theme.themesByType = { lyric: [theme('Zebra style'), theme('Apple style')], presentation: [] };
    function SortControls() {
      const mediaSort = useMediaBinSort();
      const audioSort = useAudioBinSort();
      const themeSort = useThemeBinSort();
      return <button onClick={() => {
        for (const sort of [mediaSort, audioSort, themeSort]) sort.setSort({ key: 'name', direction: 'asc' });
      }}>Sort by name</button>;
    }
    render(<Shell><SortControls /><MediaBinPanel binKind="image" /><AudioBinPanel /><ThemeBinPanel /></Shell>);
    fireEvent.click(screen.getByRole('button', { name: 'Sort by name' }));
    for (const [first, second] of [['Apple', 'Zebra'], ['Apple audio', 'Zebra audio'], ['Apple style', 'Zebra style']]) {
      expect(screen.getByText(first).compareDocumentPosition(screen.getByText(second)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});

it('applies a theme to a compatible item from the context menu and reports failures', async () => {
  state.project.lyrics = [{ id: 'song', title: 'Song' }];
  state.theme.themesByType = { lyric: [theme('Style')], presentation: [] };
  render(<Shell mode="list"><ThemeBinPanel /></Shell>);
  const row = screen.getByText('Style').closest('[role="button"]') as HTMLElement;
  const menu = await menuFor(row);
  const apply = within(menu).getByRole('menuitem', { name: 'Apply to' });
  fireEvent.keyDown(apply, { key: 'ArrowRight' });
  const song = await screen.findByRole('menuitem', { name: 'Song' });
  state.theme.applyThemeToTarget.mockRejectedValueOnce(new Error('Item removed'));
  fireEvent.click(song);
  await waitFor(() => expect(state.cast.setStatusText).toHaveBeenCalledWith('Failed to apply theme: Item removed'));
  expect(state.theme.applyThemeToTarget).toHaveBeenCalledWith('Style', { type: 'item', itemRef: { type: 'lyric', id: 'song' } });
}, 30000);

describe('collection selection boundaries', { timeout: 30000 }, () => {
  it('targets an unselected audio row without deleting the previous selection', async () => {
    state.audio.audioAssets = [media('Intro', 'audio'), media('Outro', 'audio'), media('Bridge', 'audio')];
    render(<Shell><AudioBinPanel /></Shell>);
    const intro = screen.getByRole('button', { name: /Intro/ });
    const outro = screen.getByRole('button', { name: /Outro/ });
    const bridge = screen.getByRole('button', { name: /Bridge/ });
    fireEvent.click(intro);
    fireEvent.click(outro, { ctrlKey: true });
    await chooseMenu(bridge, 'Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete "Bridge"?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledWith('Bridge'));
    expect(state.elements.deleteMedia).toHaveBeenCalledTimes(1);
    expect(state.cast.setStatusText).toHaveBeenCalledWith('Deleted Bridge');
  });

  it('duplicates and deletes a stage range after keyboard selection', async () => {
    state.project.stages = [stage('Front'), stage('Rear')];
    render(<Shell mode="grid"><StageBinPanel /></Shell>);
    const front = screen.getByRole('button', { name: /Front/ });
    const rear = screen.getByRole('button', { name: /Rear/ });
    fireEvent.click(front);
    fireEvent.click(rear, { shiftKey: true });
    await chooseMenu(rear.parentElement!, 'Duplicate');
    await waitFor(() => expect(state.stage.duplicateStage).toHaveBeenCalledTimes(2));
    await chooseMenu(front.parentElement!, 'Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete 2 stages?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(state.stage.deleteStage).toHaveBeenCalledTimes(2));
  });

  it('preserves theme selections in grid view and clears them across families', async () => {
    state.theme.themesByType = { lyric: [theme('Lyric A'), theme('Lyric B')], presentation: [theme('Deck')] };
    render(<Shell mode="grid"><ThemeBinPanel /></Shell>);
    const a = screen.getByRole('button', { name: /Lyric A/ });
    const b = screen.getByRole('button', { name: /Lyric B/ });
    const deck = screen.getByRole('button', { name: /Deck/ });
    fireEvent.click(a);
    fireEvent.click(b, { ctrlKey: true });
    await chooseMenu(b.parentElement!, 'Duplicate');
    await waitFor(() => expect(state.theme.duplicateTheme).toHaveBeenCalledTimes(2));
    await chooseMenu(deck.parentElement!, 'Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete "Deck"?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(state.theme.deleteTheme).toHaveBeenCalledWith('Deck'));
    expect(state.theme.deleteTheme).toHaveBeenCalledTimes(1);
  });
});

describe('keyboard and touch collection interactions', { timeout: 30000 }, () => {
  it('moves media selection to a touch target before opening its keyboard menu', async () => {
    state.project.mediaAssets = [media('First', 'image'), media('Second', 'image'), media('Third', 'image')];
    render(<Shell mode="grid" search="image"><MediaBinPanel binKind="image" /></Shell>);
    const first = screen.getByRole('button', { name: /First/ });
    const second = screen.getByRole('button', { name: /Second/ });
    const third = screen.getByRole('button', { name: /Third/ });
    fireEvent.click(first);
    fireEvent.click(second, { ctrlKey: true });
    fireEvent.touchStart(third, { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchEnd(third, { touches: [] });
    fireEvent.keyDown(third, { key: 'F10', shiftKey: true });
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete "Third"?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledWith('Third'));
    expect(state.elements.deleteMedia).toHaveBeenCalledTimes(1);
  });

  it('opens a stage menu from the keyboard and avoids editing on modified double clicks', async () => {
    state.project.stages = [stage('Main'), stage('Aux')];
    render(<Shell mode="grid"><StageBinPanel /></Shell>);
    const main = screen.getByRole('button', { name: /Main/ });
    const aux = screen.getByRole('button', { name: /Aux/ });
    fireEvent.doubleClick(main, { shiftKey: true });
    expect(state.stage.setCurrentStageId).not.toHaveBeenCalled();
    fireEvent.keyDown(aux, { key: 'ContextMenu' });
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(state.stage.duplicateStage).toHaveBeenCalledWith('Aux'));
  });

  it('renames a standalone theme tile and cancels a second edit', async () => {
    const item = theme('Style');
    render(<ConfirmProvider><ThemeBinItem mode="grid" theme={item} themeType="presentation" onApply={vi.fn()} /></ConfirmProvider>);
    const tile = screen.getByRole('button', { name: /Style/ });
    await chooseMenu(tile.parentElement!, 'Rename');
    const input = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(input, { target: { value: 'New style' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(state.theme.renameTheme).toHaveBeenCalledWith('Style', 'New style');
    await chooseMenu(tile.parentElement!, 'Rename');
    const second = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(second, { target: { value: 'Discard' } });
    fireEvent.keyDown(second, { key: 'Escape' });
    expect(state.theme.renameTheme).toHaveBeenCalledTimes(1);
  });

  it('restores invalid auto-clear drafts and syncs new overlay defaults', () => {
    const view = render(<Shell><OverlaySettingsPanel /></Shell>);
    const autoClear = screen.getByLabelText('Auto-clear after (ms)') as HTMLInputElement;
    fireEvent.change(autoClear, { target: { value: '-10' } });
    fireEvent.blur(autoClear);
    expect(autoClear.value).toBe('');
    expect(state.workbench.actions.updateOverlayDefaults).not.toHaveBeenCalled();
    state.workbench.state.overlayDefaults = { animationKind: 'pulse', durationMs: 800, autoClearDurationMs: 2000 };
    view.rerender(<Shell><OverlaySettingsPanel /></Shell>);
    expect((screen.getByLabelText('Transition duration (ms)') as HTMLInputElement).value).toBe('800');
    expect(autoClear.value).toBe('2000');
  });
});

describe('row and card menu actions', { timeout: 30000 }, () => {
  it('selects a list row without arming it, then replaces and deletes its source from the menu', async () => {
    const assign = vi.fn();
    const arm = vi.fn();
    const select = vi.fn((_id: string, modifiers: { shiftKey?: boolean }) => Boolean(modifiers.shiftKey));
    const target = vi.fn();
    render(<ConfirmProvider><MediaBinItem mode="list" asset={media('Clip', 'video')} isActive={false}
      onAssignLayer={assign} onArmVideo={arm} onSelectionClick={select} onContextMenuTarget={target} /></ConfirmProvider>);
    const row = screen.getByRole('button', { name: /Clip/ });
    fireEvent.click(row, { shiftKey: true });
    expect(select).toHaveBeenCalledWith('Clip', expect.objectContaining({ shiftKey: true }));
    expect(arm).not.toHaveBeenCalled();
    fireEvent.click(row);
    expect(arm).toHaveBeenCalledWith('Clip');
    expect(assign).not.toHaveBeenCalled();
    expect(state.workbench.actions.setProgramSingleSurface).toHaveBeenCalledWith('program');

    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    expect(target).toHaveBeenCalledWith('Clip');
    const menu = await screen.findByRole('menu');
    state.api.chooseImportReplacementMediaPath.mockResolvedValueOnce('/media/replacement.mp4');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Replace source…' }));
    await waitFor(() => expect(state.api.updateMediaAssetSrc).toHaveBeenCalledWith('Clip', 'cast-media://%2Fmedia%2Freplacement.mp4'));
    await chooseMenu(row, 'Delete');
    await confirmDelete();
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledWith('Clip'));
  });

  it('targets a touched list row before deleting it and preserves the other media', async () => {
    state.project.mediaAssets = [media('First', 'image'), media('Second', 'image')];
    render(<Shell mode="list"><MediaBinPanel binKind="image" /></Shell>);
    const first = screen.getByRole('button', { name: /First/ });
    const second = screen.getByRole('button', { name: /Second/ });
    fireEvent.click(first);
    fireEvent.touchStart(second, { touches: [{ clientX: 12, clientY: 12 }] });
    fireEvent.touchEnd(second, { touches: [] });
    await chooseMenu(second, 'Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete "Second"?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(state.elements.deleteMedia).toHaveBeenCalledWith('Second'));
    expect(state.elements.deleteMedia).toHaveBeenCalledTimes(1);
  });

  it('edits, renames and delegates overlay menu actions without activating on modified clicks', async () => {
    const activate = vi.fn();
    const edit = vi.fn();
    const setMode = vi.fn();
    const target = vi.fn();
    const duplicate = vi.fn(async () => {});
    const remove = vi.fn(async () => {});
    const select = vi.fn((_id: string, modifiers: { ctrlKey?: boolean }) => Boolean(modifiers.ctrlKey));
    render(<ConfirmProvider><OverlayCard overlay={overlay('Logo')} isActive={false} onActivate={activate}
      onEdit={edit} setWorkbenchMode={setMode} onSelectionClick={select} onContextMenuTarget={target}
      onDuplicateResource={duplicate} onDeleteResource={remove} /></ConfirmProvider>);
    const tile = screen.getByRole('button', { name: /Logo/ });
    fireEvent.click(tile, { ctrlKey: true });
    fireEvent.doubleClick(tile, { ctrlKey: true });
    expect(activate).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    fireEvent.click(tile);
    expect(activate).toHaveBeenCalledWith('Logo');
    expect(edit).toHaveBeenCalledWith('Logo');
    fireEvent.touchStart(tile, { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchEnd(tile, { touches: [] });
    fireEvent.keyDown(tile, { key: 'ContextMenu' });
    expect(target).toHaveBeenCalledWith('Logo');
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
    expect(setMode).toHaveBeenCalledWith('overlay-editor');
    await chooseMenu(tile.parentElement!, 'Rename');
    const name = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Brand' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(state.overlay.updateOverlayDraft).toHaveBeenCalledWith({ id: 'Logo', name: 'Brand' });
    await chooseMenu(tile.parentElement!, 'Duplicate');
    await waitFor(() => expect(duplicate).toHaveBeenCalledWith('Logo'));
    await chooseMenu(tile.parentElement!, 'Delete');
    await waitFor(() => expect(remove).toHaveBeenCalledWith('Logo'));
    expect(state.overlay.deleteOverlay).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
