// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchProvider, useWorkbench } from '../../../apps/cast/renderer/contexts/workbench-context';
import { ResourceDrawer } from '../../../apps/cast/renderer/screens/show/resource-drawer';
import { ProgramPanel } from '../../../apps/cast/renderer/screens/show/program-panel';
import { ShowScreen } from '../../../apps/cast/renderer/screens/show/page';
import { useBinControls } from '../../../apps/cast/renderer/components/controls/bin-controls';
import { AUTOMATION_TRIGGER_EVENT } from '../../../apps/cast/renderer/utils/automation-events';

const fixture = vi.hoisted(() => ({
  importMedia: vi.fn(), createTheme: vi.fn(), openItem: vi.fn(), createOverlay: vi.fn(),
  createStage: vi.fn(), setStage: vi.fn(), createAutomation: vi.fn(), cancelAutomations: vi.fn(),
  clearLayer: vi.fn(), clearAllLayers: vi.fn(), clearAudio: vi.fn(), setOverlayMode: vi.fn(),
  layers: { mediaLayerAsset: null as object | null, videoLayerAsset: null as object | null, contentLayerVisible: false, activeOverlays: [] as object[], overlayMode: 'single' },
  audio: { currentAudioAssetId: null as string | null },
  output: null as object | null,
  variant: 'empty' as 'empty' | 'single-grid' | 'single-list',
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlideData: () => ({ currentSlide: null, liveSlide: null, isOutputArmedOnCurrent: false }),
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({ importMedia: fixture.importMedia }),
  useElementActions: () => ({ importMedia: fixture.importMedia }),
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useThemeEditor: () => ({ createTheme: fixture.createTheme }),
  useOverlayEditor: () => ({ createOverlay: fixture.createOverlay }),
  useStageEditor: () => ({ createStage: fixture.createStage }),
}));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  usePresentationLayers: () => ({ ...fixture.layers, clearLayer: fixture.clearLayer, clearAllLayers: fixture.clearAllLayers, setOverlayMode: fixture.setOverlayMode }),
  useAudio: () => ({ ...fixture.audio, clearAudio: fixture.clearAudio }),
  useStagePlayback: () => ({ setCurrentStageId: fixture.setStage }),
}));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentOutputItemRef: fixture.output }),
}));
function Bin({ name }: { name: string }) {
  const { state } = useBinControls();
  return createElement('div', { 'data-testid': 'bin', 'data-view': state.viewMode, 'data-search': state.searchValue, 'data-grid': state.grid?.value ?? 'none' }, name);
}
vi.mock('../../../apps/cast/renderer/features/automation', () => ({
  AutomationBinPanel: () => <Bin name="automations" />,
  useAutomation: () => ({ actions: { createAutomation: fixture.createAutomation, cancelActiveAutomations: fixture.cancelAutomations } }),
  SlideBindingsBadge: ({ slideId }: { slideId: string }) => <span>Bindings {slideId}</span>,
}));
vi.mock('../../../apps/cast/renderer/features/assets', () => ({
  MediaBinPanel: ({ binKind }: { binKind: string }) => <Bin name={binKind} />,
  AudioBinPanel: () => <Bin name="audio" />,
  ThemeBinPanel: () => <Bin name="themes" />,
  OverlayBinPanel: () => <Bin name="overlays" />,
  StageBinPanel: () => <Bin name="stage" />,
}));
vi.mock('../../../apps/cast/renderer/features/items', () => ({
  useCreateItem: () => ({ open: fixture.openItem }),
  DeckBinPanel: () => <div>Deck bin</div>,
  useDeckBrowserView: () => ({ items: [], showPlaylistTabs: false, contentVariant: fixture.variant }),
  DeckBrowserToolbar: () => <div>Deck toolbar</div>,
  SlideBrowserContent: ({ variant, integrations }: {
    variant: string;
    integrations: { renderBindingsBadge: (id: string) => ReactNode; renderActionsMenu: (ids: string[]) => ReactNode };
  }) => <div>{variant}{integrations.renderBindingsBadge('slide')}{integrations.renderActionsMenu(['slide'])}</div>,
}));
vi.mock('../../../apps/cast/renderer/features/playback', async () => ({
  AudioTransportControls: () => <div>Audio transport</div>,
  VideoTransportControls: () => <div>Video transport</div>,
  ProgramModeHeader: (await import('../../../apps/cast/renderer/features/playback/program-mode-header')).ProgramModeHeader,
  SurfacesArea: () => <div>Output surfaces</div>,
  TimersPanel: () => <div>Timer list</div>,
}));
vi.mock('../../../apps/cast/renderer/features/playlists', () => ({ PlaylistPanels: () => <div>Playlists</div> }));
vi.mock('@renderer/components/layout/panel-split/split-panel', () => ({
  SplitPanel: {
    Panel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    Segment: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  },
}));
vi.mock('@renderer/components/feedback/panel-error-boundary', () => ({
  PanelErrorBoundary: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../../apps/cast/renderer/screens/shared/slide-actions-menu', () => ({ SlideActionsMenu: ({ slideIds }: { slideIds: string[] }) => <span>Actions {slideIds.join(',')}</span> }));

function CurrentMode() {
  return <output data-testid="mode">{useWorkbench().state.workbenchMode}</output>;
}

function Drawer() {
  const { state } = useWorkbench();
  return <><output data-testid="tab">{state.drawerTab}</output><ResourceDrawer.Root><ResourceDrawer.Header /><ResourceDrawer.Body /></ResourceDrawer.Root></>;
}

function selectMenu(label: string, trigger = 'More actions') {
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  return within(screen.getByRole('menu')).getByText(label);
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  fixture.layers = { mediaLayerAsset: null, videoLayerAsset: null, contentLayerVisible: false, activeOverlays: [], overlayMode: 'single' };
  fixture.audio.currentAudioAssetId = null;
  fixture.output = null;
  fixture.variant = 'empty';
  fixture.createOverlay.mockResolvedValue('overlay');
  fixture.createStage.mockResolvedValue('stage');
  fixture.createAutomation.mockResolvedValue('automation');
  fixture.importMedia.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('show resource drawer', () => {
  it('switches bins, resets search, sorts and creates resources from their menus', async () => {
    render(<WorkbenchProvider><Drawer /></WorkbenchProvider>);
    expect(screen.getByText('Deck bin')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value: 'opening' } });
    fireEvent.click(await selectMenu('New lyric'));
    expect(fixture.openItem).toHaveBeenCalledWith('lyric');
    fireEvent.click(await selectMenu('New presentation'));
    expect(fixture.openItem).toHaveBeenCalledWith('presentation');
    fireEvent.click(await selectMenu('Slide count'));
    expect(JSON.parse(localStorage.getItem('lumacast.deck-bin-sort')!)).toEqual({ key: 'slides', direction: 'desc' });
    fireEvent.click(screen.getByRole('tab', { name: 'Images' }));
    expect(screen.getByRole('textbox', { name: 'Search' }).getAttribute('placeholder')).toBe('Search image…');
    expect((screen.getByRole('textbox', { name: 'Search' }) as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('bin').textContent).toBe('image');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value: 'sky' } });
    expect(screen.getByTestId('bin').getAttribute('data-search')).toBe('sky');
    fireEvent.click(await selectMenu('Name'));
    expect(JSON.parse(localStorage.getItem('lumacast.media-bin-sort')!)).toEqual({ key: 'name', direction: 'desc' });
    fireEvent.click(await selectMenu('Name'));
    expect(JSON.parse(localStorage.getItem('lumacast.media-bin-sort')!)).toEqual({ key: 'name', direction: 'asc' });
    fireEvent.click(await selectMenu('List'));
    expect(screen.getByTestId('bin').getAttribute('data-view')).toBe('list');
    fireEvent.click(await selectMenu('Grid'));
    expect(screen.getByTestId('bin').getAttribute('data-view')).toBe('grid');
    fireEvent.click(screen.getByRole('tab', { name: 'Videos' }));
    expect(screen.getByText('Video transport')).toBeTruthy();
    expect(screen.getByTestId('bin').textContent).toBe('video');
    fireEvent.click(screen.getByRole('tab', { name: 'Audio' }));
    expect(screen.getByText('Audio transport')).toBeTruthy();
    expect(screen.getByTestId('bin').getAttribute('data-grid')).toBe('none');
    fireEvent.click(await selectMenu('Date created'));
    expect(JSON.parse(localStorage.getItem('lumacast.audio-bin-sort')!)).toEqual({ key: 'created', direction: 'desc' });
    fireEvent.click(screen.getByRole('tab', { name: 'Themes' }));
    expect(screen.getByTestId('bin').textContent).toBe('themes');
    fireEvent.click(await selectMenu('New lyric theme'));
    expect(fixture.createTheme).toHaveBeenCalledWith('lyric');
    fireEvent.click(selectMenu('New presentation theme'));
    expect(fixture.createTheme).toHaveBeenLastCalledWith('presentation');
  }, 45000);

  it('imports selected and dropped files only into media bins', async () => {
    const { container } = render(<WorkbenchProvider><Drawer /></WorkbenchProvider>);
    const footer = container.querySelector('footer')!;
    const image = new File(['pixels'], 'sky.png', { type: 'image/png' });
    const transfer = { items: [{ kind: 'file' }], files: [image], dropEffect: 'none' };
    expect(fireEvent.dragOver(footer, { dataTransfer: transfer })).toBe(true);
    expect(fireEvent.drop(footer, { dataTransfer: transfer })).toBe(true);
    expect(fixture.importMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Images' }));
    expect(fireEvent.dragOver(footer, { dataTransfer: { items: [{ kind: 'string' }] } })).toBe(true);
    expect(fireEvent.dragOver(footer, { dataTransfer: transfer })).toBe(false);
    expect(transfer.dropEffect).toBe('copy');
    fireEvent(footer, new MouseEvent('dragleave', { bubbles: true, relatedTarget: footer.firstChild }));
    expect(footer.className).toContain('border-t-focus');
    fireEvent.dragLeave(footer, { relatedTarget: null });
    expect(footer.className).not.toContain('border-t-focus');
    expect(fireEvent.drop(footer, { dataTransfer: transfer })).toBe(false);
    expect(fixture.importMedia).toHaveBeenLastCalledWith(transfer.files, 'image');
    const input = container.querySelector('input[type=file]')!;
    fireEvent.change(input, { target: { files: [] } });
    fireEvent.change(input, { target: { files: [image] } });
    expect(fixture.importMedia).toHaveBeenCalledTimes(2);
    expect(fixture.importMedia).toHaveBeenLastCalledWith([image], 'image');
    fireEvent.click(screen.getByRole('tab', { name: 'Videos' }));
    const click = vi.spyOn(input as HTMLInputElement, 'click');
    fireEvent.click(await selectMenu('Import videos'));
    expect(click).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('tab', { name: 'Audio' }));
    fireEvent.change(input, { target: { files: [new File(['sound'], 'sound.wav', { type: 'audio/wav' })] } });
    expect(fixture.importMedia.mock.lastCall?.[1]).toBe('audio');
  }, 20000);
});

describe('show program panel', () => {
  it('clears only active layers and signals slide-scoped automations on operator clears', async () => {
    const triggers = vi.fn();
    window.addEventListener(AUTOMATION_TRIGGER_EVENT, triggers);
    const view = render(<WorkbenchProvider><ProgramPanel /></WorkbenchProvider>);
    const clear = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
    expect(clear('Clear all layers').disabled).toBe(true);
    fixture.layers = { ...fixture.layers, mediaLayerAsset: {}, videoLayerAsset: {}, contentLayerVisible: true, activeOverlays: [{}] };
    fixture.output = {};
    fixture.audio.currentAudioAssetId = 'audio';
    view.rerender(<WorkbenchProvider><ProgramPanel /></WorkbenchProvider>);
    for (const name of ['Clear media layer', 'Clear video layer', 'Clear content layer', 'Clear overlays', 'Clear audio', 'Clear all layers']) {
      expect(clear(name).disabled).toBe(false);
      fireEvent.click(clear(name));
    }
    expect(fixture.clearLayer.mock.calls).toEqual([['media'], ['video'], ['content'], ['overlay']]);
    expect(fixture.clearAudio).toHaveBeenCalledTimes(2);
    expect(fixture.clearAllLayers).toHaveBeenCalledOnce();
    expect(triggers).toHaveBeenCalledTimes(2);
    expect((triggers.mock.calls[0][0] as CustomEvent).detail).toEqual({ triggerType: 'slide.activate', sourceId: null });
    window.removeEventListener(AUTOMATION_TRIGGER_EVENT, triggers);
  });

  it('creates assets, changes overlay settings and keeps search scoped to each tab', async () => {
    render(<WorkbenchProvider><CurrentMode /><ProgramPanel /></WorkbenchProvider>);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value: 'lower third' } });
    expect(screen.getByTestId('bin').getAttribute('data-search')).toBe('lower third');
    fireEvent.click(await selectMenu('Allow multiple overlays'));
    expect(fixture.setOverlayMode).toHaveBeenCalledWith('multiple');
    fixture.layers = { ...fixture.layers, overlayMode: 'multiple' };
    // Re-render with the updated playback state before toggling back.
    fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value: 'lower third 2' } });
    fireEvent.click(selectMenu('Allow multiple overlays'));
    expect(fixture.setOverlayMode).toHaveBeenLastCalledWith('single');
    fireEvent.click(selectMenu('Edit overlays'));
    expect(screen.getByTestId('mode').textContent).toBe('overlay-editor');
    fireEvent.click(screen.getByRole('button', { name: 'Add overlay' }));
    await waitFor(() => expect(screen.getByTestId('mode').textContent).toBe('overlay-editor'));
    fireEvent.click(screen.getByRole('tab', { name: 'Stage' }));
    expect((screen.getByRole('textbox', { name: 'Search' }) as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Add stage' }));
    await waitFor(() => expect(fixture.setStage).toHaveBeenCalledWith('stage'));
    fixture.createStage.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole('button', { name: 'Add stage' }));
    await waitFor(() => expect(screen.getByTestId('mode').textContent).toBe('stage-editor'));
    expect(fixture.setStage).toHaveBeenCalledTimes(1);
    fireEvent.click(selectMenu('Edit stages'));
    expect(screen.getByTestId('mode').textContent).toBe('stage-editor');
    fireEvent.click(await selectMenu('List'));
    expect(screen.getByTestId('bin').getAttribute('data-view')).toBe('list');
    fireEvent.click(screen.getByRole('tab', { name: 'Automations' }));
    expect(screen.getByTestId('bin').getAttribute('data-view')).toBe('grid');
    fireEvent.click(await selectMenu('Cancel active automations'));
    expect(fixture.cancelAutomations).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Add automation' }));
    await waitFor(() => expect(screen.getByTestId('mode').textContent).toBe('automation-editor'));
    fireEvent.click(screen.getByRole('tab', { name: 'Timers' }));
    expect(screen.getByText('Timer list')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Search' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Stage' }));
    expect(screen.getByTestId('bin').getAttribute('data-view')).toBe('list');
  }, 45000);

  it('renders the show screen with its browser, library, drawer and playback panels', () => {
    const view = render(<WorkbenchProvider><ShowScreen /></WorkbenchProvider>);
    expect(screen.getByText('Playlists')).toBeTruthy();
    expect(screen.getByText('Deck toolbar')).toBeTruthy();
    expect(screen.getByText('Deck bin')).toBeTruthy();
    expect(screen.getByText('Output surfaces')).toBeTruthy();
    expect(screen.getByRole('tablist', { name: 'Resource tabs' })).toBeTruthy();
    fixture.variant = 'single-grid';
    view.rerender(<WorkbenchProvider><ShowScreen /></WorkbenchProvider>);
    const browser = screen.getByRole('region', { name: 'Slide browser' });
    browser.focus();
    expect(document.activeElement).toBe(browser);
    expect(browser.className).not.toMatch(/focus-visible:(?:outline|ring)/);
    expect(screen.getByText('Bindings slide')).toBeTruthy();
    expect(screen.getByText('Actions slide')).toBeTruthy();
    fixture.variant = 'single-list';
    view.rerender(<WorkbenchProvider><ShowScreen /></WorkbenchProvider>);
    expect(screen.getByText('single-list')).toBeTruthy();
    expect(document.activeElement).toBe(browser);
  });
});
