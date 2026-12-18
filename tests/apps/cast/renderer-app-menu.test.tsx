// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { menuCommandClaimRegistry, type AppMenuCommandId, type AppMenuState } from '@lumacast/commands';
import { useAppMenu } from '@renderer/application/use-app-menu';
import { resetMenuCommandKeydownHistory } from '@renderer/utils/menu-editable';

const fixture = vi.hoisted(() => {
  const asyncAction = () => vi.fn(async () => undefined);
  return {
    listener: null as null | ((id: AppMenuCommandId) => void),
    platform: 'win32', updateMenu: vi.fn(), unsubscribe: vi.fn(),
    choosePath: vi.fn<() => Promise<string | null>>(),
    exportBundle: vi.fn(async () => ({ itemCount: 1 })),
    readClipboard: vi.fn<() => Promise<string>>(),
    setStatus: vi.fn(), globalUndo: asyncAction(), globalRedo: asyncAction(),
    navigation: {
      currentPlaylistId: null as string | null,
      currentItem: null as null | { title: string },
      currentItemRef: null as null | { id: string },
      createPresentation: asyncAction(), createPlaylist: asyncAction(), createSeparator: asyncAction(),
    },
    slides: {
      currentSlide: null as null | { id: string },
      slides: [] as Array<{ id: string }>, currentSlideIndex: -1,
      createSlide: asyncAction(), deleteSlide: asyncAction(), takeSlide: vi.fn(),
      goPrev: vi.fn(), goNext: vi.fn(),
    },
    elements: {
      selectedElementIds: [] as string[], selectedElementId: null as string | null,
      undo: asyncAction(), redo: asyncAction(), cutSelection: asyncAction(),
      copySelection: vi.fn(), pasteSelection: asyncAction(), duplicateSelection: asyncAction(),
      deleteSelected: asyncAction(), clearSelection: vi.fn(),
    },
    workbench: { state: { workbenchMode: 'show' }, overlayStack: { stack: [] as string[] },
      actions: { setWorkbenchMode: vi.fn() } },
    deck: { slideBrowserMode: 'grid', setSlideBrowserMode: vi.fn() },
    openLyric: vi.fn(), openPalette: vi.fn(), clear: vi.fn(), toggle: vi.fn(),
    outputs: [] as Array<{ channel: { id: string }; status: { kind: string } }>,
    presentations: [] as Array<{ id: string }>, lyrics: [] as Array<{ id: string }>,
    clipboardAvailable: false,
  };
});
vi.mock('@renderer/runtime/cast-gateway', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/runtime/cast-gateway')>(),
  castApi: {
  get platform() { return fixture.platform; },
  updateAppMenuState: fixture.updateMenu,
  onAppMenuCommand: (listener: (id: AppMenuCommandId) => void) => {
    fixture.listener = listener;
    return () => { fixture.listener = null; fixture.unsubscribe(); };
  },
  chooseBundleExportPath: fixture.choosePath, exportBundle: fixture.exportBundle, readClipboardText: fixture.readClipboard,
} }));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({
  setStatusText: fixture.setStatus, undo: fixture.globalUndo, redo: fixture.globalRedo, canUndo: true, canRedo: false,
}) }));
vi.mock('@renderer/contexts/output-channels', () => ({
  AUDIENCE_CHANNEL_ID: 'audience', STAGE_CHANNEL_ID: 'stage',
  useOutputChannelActions: () => ({ toggle: fixture.toggle }), useOutputChannels: () => fixture.outputs,
}));
vi.mock('@renderer/contexts/navigation-context', () => ({ useNavigation: () => fixture.navigation }));
vi.mock('@renderer/contexts/slide-context', () => ({ useSlides: () => fixture.slides }));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({ useElements: () => fixture.elements }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => fixture.workbench }));
vi.mock('@renderer/features/items', () => ({
  useDeckBrowser: () => fixture.deck, useLyricEditor: () => ({ openNew: fixture.openLyric }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({
  presentations: fixture.presentations, lyrics: fixture.lyrics,
}) }));
vi.mock('@renderer/contexts/command-palette-context', () => ({ useCommandPalette: () => ({ open: fixture.openPalette }) }));
vi.mock('@renderer/hooks/use-clear-all-output', () => ({ useClearAllOutput: () => fixture.clear }));
vi.mock('@renderer/contexts/element/use-element-history', () => ({ hasClipboardContent: () => fixture.clipboardAvailable }));

function send(id: AppMenuCommandId) {
  act(() => { fixture.listener?.(id); });
}
function focus(element: HTMLElement) { act(() => element.focus()); }
function element(tag: 'input' | 'button' | 'div', attributes: Record<string, string> = {}) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  document.body.append(node);
  return node;
}
function menuState(): AppMenuState { return fixture.updateMenu.mock.lastCall![0] as AppMenuState; }

beforeEach(() => {
  vi.clearAllMocks();
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
  fixture.platform = 'win32';
  fixture.workbench.state.workbenchMode = 'show';
  fixture.workbench.overlayStack.stack = [];
  fixture.navigation.currentPlaylistId = null;
  fixture.navigation.currentItem = null;
  fixture.navigation.currentItemRef = null;
  fixture.slides.currentSlide = null;
  fixture.slides.slides = [];
  fixture.slides.currentSlideIndex = -1;
  fixture.elements.selectedElementIds = [];
  fixture.elements.selectedElementId = null;
  fixture.outputs = [];
  fixture.presentations = [];
  fixture.lyrics = [];
  fixture.clipboardAvailable = false;
  fixture.choosePath.mockReset();
  fixture.readClipboard.mockReset();
  Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => false) });
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'execCommand');
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
});

it('publishes menu capabilities as selection, output and focus change, then unsubscribes', () => {
  fixture.outputs = [{ channel: { id: 'audience' }, status: { kind: 'on' } }, { channel: { id: 'stage' }, status: { kind: 'off' } }];
  fixture.slides.currentSlide = { id: 's1' };
  fixture.slides.slides = [{ id: 's1' }, { id: 's2' }];
  fixture.slides.currentSlideIndex = 0;
  fixture.presentations = [{ id: 'deck' }];
  const view = renderHook(useAppMenu);
  expect(menuState()).toMatchObject({ hasCurrentSlide: true, hasMultipleSlides: true, canGoToNextSlide: true,
    canGoToPreviousSlide: false, canCopy: true, canExportWorkspace: true, audienceOutputEnabled: true,
    hasStageOutput: true, stageOutputEnabled: false, canDuplicate: false });
  fixture.workbench.state.workbenchMode = 'item-editor';
  fixture.elements.selectedElementIds = ['element'];
  fixture.clipboardAvailable = true;
  view.rerender();
  expect(menuState()).toMatchObject({ hasEditableSelection: true, canDuplicate: true, canCut: true, canPaste: true, canUndo: true });
  const input = element('input');
  focus(input);
  expect(menuState()).toMatchObject({ hasEditableFocus: true, canRedo: true, canDelete: true });
  focus(element('button'));
  expect(menuState()).toMatchObject({ hasEditableFocus: false, canRedo: false });
  view.unmount();
  expect(fixture.unsubscribe).toHaveBeenCalled();
  expect(fixture.listener).toBeNull();
});

it('routes file and view commands to their owning services', () => {
  renderHook(useAppMenu);
  send('file.newPresentation');
  send('file.newLyric');
  send('file.newPlaylist');
  send('file.newSeparator');
  send('file.newSlide');
  send('view.openCommandPalette');
  send('app.openSettings');
  send('view.mode.deckEditor');
  send('view.mode.overlayEditor');
  send('view.mode.themeEditor');
  send('view.mode.stageEditor');
  send('view.mode.automationEditor');
  send('view.mode.stream');
  send('view.mode.show');
  send('view.slideBrowser.grid');
  send('view.slideBrowser.list');
  expect(fixture.navigation.createPresentation).toHaveBeenCalledOnce();
  expect(fixture.navigation.createPlaylist).toHaveBeenCalledOnce();
  expect(fixture.navigation.createSeparator).toHaveBeenCalledOnce();
  expect(fixture.openLyric).toHaveBeenCalledOnce();
  expect(fixture.slides.createSlide).toHaveBeenCalledOnce();
  expect(fixture.openPalette).toHaveBeenCalledOnce();
  expect(fixture.workbench.actions.setWorkbenchMode.mock.calls.map(([mode]) => mode))
    .toEqual(['settings', 'item-editor', 'overlay-editor', 'theme-editor', 'stage-editor', 'automation-editor', 'stream', 'show']);
  expect(fixture.deck.setSlideBrowserMode.mock.calls).toEqual([['grid'], ['list']]);
});

it('exports the current item or the full workspace and respects cancelled save dialogs', async () => {
  const view = renderHook(useAppMenu);
  send('file.exportCurrentItem');
  send('file.exportWorkspace');
  expect(fixture.choosePath).not.toHaveBeenCalled();
  fixture.navigation.currentItem = { title: 'Morning' };
  fixture.navigation.currentItemRef = { id: 'deck' };
  fixture.presentations = [{ id: 'deck' }];
  fixture.lyrics = [{ id: 'song' }];
  view.rerender();
  fixture.choosePath.mockResolvedValueOnce(null).mockResolvedValueOnce('/tmp/morning.cast').mockResolvedValueOnce('/tmp/workspace.cast');
  await act(async () => { fixture.listener?.('file.exportCurrentItem'); });
  expect(fixture.exportBundle).not.toHaveBeenCalled();
  await act(async () => { fixture.listener?.('file.exportCurrentItem'); });
  expect(fixture.exportBundle).toHaveBeenCalledWith(['deck'], '/tmp/morning.cast');
  expect(fixture.setStatus).toHaveBeenCalledWith('Exported 1 item.');
  await act(async () => { fixture.listener?.('file.exportWorkspace'); });
  expect(fixture.exportBundle).toHaveBeenLastCalledWith(['deck', 'song'], '/tmp/workspace.cast',
    { includeAllThemes: true, includeOverlays: true, includeStages: true });
  expect(fixture.setStatus).toHaveBeenLastCalledWith('Exported 1 item plus workspace assets.');
});

it('routes edits to canvas, slides or global history according to the active workbench', async () => {
  fixture.slides.currentSlide = { id: 'slide' };
  const view = renderHook(useAppMenu);
  send('edit.undo');
  send('edit.redo');
  expect(fixture.globalUndo).toHaveBeenCalledOnce();
  expect(fixture.globalRedo).toHaveBeenCalledOnce();
  fixture.workbench.state.workbenchMode = 'item-editor';
  fixture.elements.selectedElementId = 'shape';
  view.rerender();
  fixture.elements.undo.mockRejectedValueOnce(new Error('deleted concurrently'));
  fixture.elements.redo.mockRejectedValueOnce(new Error('deleted concurrently'));
  await act(async () => { fixture.listener?.('edit.undo'); fixture.listener?.('edit.redo'); });
  send('edit.cut');
  send('edit.paste');
  send('edit.duplicate');
  send('edit.delete');
  send('edit.clearSelection');
  expect(fixture.elements.undo).toHaveBeenCalledOnce();
  expect(fixture.elements.redo).toHaveBeenCalledOnce();
  expect(fixture.elements.cutSelection).toHaveBeenCalledOnce();
  expect(fixture.elements.pasteSelection).toHaveBeenCalledOnce();
  expect(fixture.elements.duplicateSelection).toHaveBeenCalledOnce();
  expect(fixture.elements.deleteSelected).toHaveBeenCalledOnce();
  expect(fixture.elements.clearSelection).toHaveBeenCalledOnce();
  fixture.elements.selectedElementId = null;
  view.rerender();
  send('edit.delete');
  expect(fixture.slides.deleteSlide).toHaveBeenCalledWith('slide');
});

it('keeps text edits in focused fields and native text selections ahead of canvas copy', async () => {
  renderHook(useAppMenu);
  const input = element('input') as HTMLInputElement;
  input.value = 'hello';
  focus(input);
  send('edit.undo');
  send('edit.redo');
  send('edit.cut');
  send('edit.delete');
  send('edit.copy');
  send('edit.duplicate');
  expect(document.execCommand).toHaveBeenCalledWith('undo', false, undefined);
  expect(document.execCommand).toHaveBeenCalledWith('delete', false, undefined);
  expect(fixture.globalUndo).not.toHaveBeenCalled();
  expect(fixture.elements.copySelection).not.toHaveBeenCalled();
  expect(fixture.elements.duplicateSelection).not.toHaveBeenCalled();
  input.readOnly = true;
  const before = vi.mocked(document.execCommand).mock.calls.length;
  send('edit.cut');
  send('edit.undo');
  send('edit.delete');
  await act(async () => { fixture.listener?.('edit.paste'); });
  expect(vi.mocked(document.execCommand).mock.calls).toHaveLength(before);
  focus(element('button'));
  vi.mocked(document.execCommand).mockReturnValueOnce(true);
  send('edit.copy');
  expect(fixture.elements.copySelection).not.toHaveBeenCalled();
  send('edit.copy');
  expect(fixture.elements.copySelection).toHaveBeenCalledOnce();
});

it('inserts pasted text into the focused field and abandons insertion if focus moves', async () => {
  renderHook(useAppMenu);
  const input = element('input') as HTMLInputElement;
  input.value = 'hello';
  focus(input);
  input.setSelectionRange(1, 4);
  fixture.readClipboard.mockResolvedValueOnce('i');
  await act(async () => { fixture.listener?.('edit.paste'); });
  expect(input.value).toBe('hio');
  let resolve!: (text: string) => void;
  fixture.readClipboard.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  send('edit.paste');
  focus(element('button'));
  await act(async () => { resolve('unexpected'); });
  expect(input.value).toBe('hio');
  expect(fixture.elements.pasteSelection).not.toHaveBeenCalled();
});

it('blocks commands under overlays and in Stream or Settings while keeping view commands available', () => {
  const view = renderHook(useAppMenu);
  fixture.workbench.overlayStack.stack = ['dialog'];
  view.rerender();
  send('edit.undo');
  send('edit.cut');
  send('edit.paste');
  send('edit.delete');
  send('playback.takeSlide');
  send('playback.toggleAudienceOutput');
  expect(fixture.globalUndo).not.toHaveBeenCalled();
  expect(fixture.elements.cutSelection).not.toHaveBeenCalled();
  expect(fixture.slides.takeSlide).not.toHaveBeenCalled();
  expect(fixture.toggle).not.toHaveBeenCalled();
  send('view.openCommandPalette');
  expect(fixture.openPalette).toHaveBeenCalledOnce();
  fixture.workbench.overlayStack.stack = [];
  fixture.workbench.state.workbenchMode = 'stream';
  view.rerender();
  send('playback.nextSlide');
  send('playback.clearAllLayers');
  send('edit.delete');
  expect(fixture.slides.goNext).not.toHaveBeenCalled();
  expect(fixture.clear).not.toHaveBeenCalled();
  const input = element('input');
  focus(input);
  send('edit.undo');
  expect(document.execCommand).toHaveBeenCalledWith('undo', false, undefined);
  send('playback.takeSlide');
  expect(fixture.slides.takeSlide).not.toHaveBeenCalled();
});

it('suppresses a shortcut echo while honoring an explicit menu click', () => {
  renderHook(useAppMenu);
  fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
  menuCommandClaimRegistry.claim('edit.undo');
  send('edit.undo');
  expect(fixture.globalUndo).not.toHaveBeenCalled();
  menuCommandClaimRegistry.claim('edit.undo');
  resetMenuCommandKeydownHistory();
  send('edit.undo');
  expect(fixture.globalUndo).toHaveBeenCalledOnce();
  send('playback.takeSlide');
  send('playback.previousSlide');
  send('playback.nextSlide');
  send('playback.clearAllLayers');
  send('playback.toggleAudienceOutput');
  send('playback.toggleStageOutput');
  expect(fixture.slides.takeSlide).toHaveBeenCalledOnce();
  expect(fixture.slides.goPrev).toHaveBeenCalledOnce();
  expect(fixture.slides.goNext).toHaveBeenCalledOnce();
  expect(fixture.clear).toHaveBeenCalledOnce();
  expect(fixture.toggle.mock.calls).toEqual([['audience'], ['stage']]);
});

it.each(['darwin', 'win32', 'linux'])('routes %s File chords once and respects item and playlist availability', async platform => {
  fixture.platform = platform;
  const mac = platform === 'darwin';
  const view = renderHook(useAppMenu);
  const row = element('button', { 'data-shortcuts-scope': 'ignore', 'data-file-shortcuts': 'allow' });
  const press = (key: string, shiftKey = true) => fireEvent.keyDown(row, { key, shiftKey, ctrlKey: !mac, metaKey: mac });
  expect(press('S')).toBe(true);
  expect(press('N')).toBe(true);
  expect(press('E')).toBe(true);
  expect(press('e', false)).toBe(true);
  expect(fixture.navigation.createSeparator).not.toHaveBeenCalled();
  expect(fixture.slides.createSlide).not.toHaveBeenCalled();
  expect(fixture.choosePath).not.toHaveBeenCalled();

  fixture.navigation.currentItemRef = { id: 'deck' };
  fixture.navigation.currentItem = { title: 'Song' };
  fixture.navigation.currentPlaylistId = 'playlist';
  fixture.presentations = [{ id: 'deck' }];
  fixture.choosePath.mockResolvedValue(null);
  view.rerender();
  expect(press('n', false)).toBe(false);
  expect(press('L')).toBe(false);
  expect(press('p')).toBe(false);
  expect(press('S')).toBe(false);
  expect(press('N')).toBe(false);
  expect(press('e', false)).toBe(false);
  expect(press('E')).toBe(false);
  send('file.newPlaylist');
  send('file.exportCurrentItem');
  expect(fixture.navigation.createPresentation).toHaveBeenCalledOnce();
  expect(fixture.navigation.createSeparator).toHaveBeenCalledOnce();
  expect(fixture.navigation.createPlaylist).toHaveBeenCalledOnce();
  expect(fixture.openLyric).toHaveBeenCalledOnce();
  expect(fixture.slides.createSlide).toHaveBeenCalledOnce();
  expect(fixture.choosePath.mock.calls).toEqual([['Song'], ['cast-workspace']]);
  send('file.newPlaylist');
  expect(fixture.navigation.createPlaylist).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(press('p')).toBe(true);
});

it('keeps File shortcuts out of editing, ignored scopes, dialogs, Stream and Settings, including native echoes', () => {
  const view = renderHook(useAppMenu);
  function blocked(target: HTMLElement, options: KeyboardEventInit = {}) {
    fireEvent.keyDown(target, { key: 'P', shiftKey: true, ctrlKey: true, ...options });
    send('file.newPlaylist');
    expect(fixture.navigation.createPlaylist).not.toHaveBeenCalled();
  }
  const row = element('div', { 'data-shortcuts-scope': 'ignore', 'data-file-shortcuts': 'allow' });
  const input = element('input');
  row.append(input);
  blocked(input);
  blocked(element('div', { contenteditable: 'true' }));
  blocked(element('button', { 'data-shortcuts-scope': 'ignore' }));
  blocked(row, { repeat: true });
  blocked(row, { isComposing: true });
  const local = element('button');
  local.addEventListener('keydown', e => e.stopPropagation());
  blocked(local);
  const consumed = element('button');
  consumed.addEventListener('keydown', e => e.preventDefault());
  blocked(consumed);
  for (const modifiers of [{ altKey: true }, { ctrlKey: false }, { shiftKey: false }, { metaKey: true }, { ctrlKey: false, metaKey: true }]) {
    expect(fireEvent.keyDown(row, { key: 'P', shiftKey: true, ctrlKey: true, ...modifiers })).toBe(true);
  }
  fixture.workbench.overlayStack.stack = ['dialog'];
  view.rerender();
  blocked(row);
  fixture.workbench.overlayStack.stack = [];
  for (const mode of ['stream', 'settings']) {
    fixture.workbench.state.workbenchMode = mode;
    view.rerender();
    blocked(row);
  }
});
