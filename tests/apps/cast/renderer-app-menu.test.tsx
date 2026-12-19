// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  menuCommandClaimRegistry, setWorkspaceMenu, type AppMenuCommandId, type AppMenuState,
} from '@lumacast/commands';
import type { AppMenuEventPayloads } from '@lumacast/protocol';
import { useAppMenu } from '@renderer/application/use-app-menu';
import { resetMenuCommandKeydownHistory } from '@renderer/utils/menu-editable';
import { useFocusedMenuActions } from '@renderer/utils/focused-menu-actions';
import { useRef } from 'react';

const fixture = vi.hoisted(() => {
  const action = () => vi.fn(async () => undefined);
  return {
    listener: null as null | ((message: AppMenuEventPayloads['command']) => void),
    platform: 'win32', updateMenu: vi.fn(), unsubscribe: vi.fn(), review: action(),
    undo: action(), redo: action(), canUndo: true, canRedo: false,
    navigation: {
      currentPlaylistId: null as string | null,
      currentItem: null as { title: string } | null,
      currentItemRef: null as { type: 'presentation'; id: string } | null,
      createPresentation: action(), createPlaylist: action(), createSeparator: action(),
    },
    slides: {
      currentSlide: null as { id: string; runtimeBlank?: boolean } | null,
      slides: [] as { id: string }[], currentSlideIndex: -1,
      createSlide: action(), takeSlide: vi.fn(), goPrev: vi.fn(), goNext: vi.fn(),
    },
    elements: {
      selectedElementIds: [] as string[], effectiveElements: [] as { id: string; payload: { locked?: boolean; visible?: boolean } }[],
      cutSelection: action(), copySelection: vi.fn(), pasteSelection: action(), duplicateSelection: action(),
      deleteSelected: action(), clearSelection: vi.fn(), selectElements: vi.fn(),
    },
    workbench: { state: { workbenchMode: 'show' }, overlayStack: { stack: [] as string[] },
      actions: { setWorkbenchMode: vi.fn(), setSettingsTab: vi.fn() } },
    deck: { slideBrowserMode: 'grid', setSlideBrowserMode: vi.fn() },
    deckTargets: null as readonly { type: 'presentation'; id: string }[] | null,
    openLyric: vi.fn(), openPalette: vi.fn(), clear: vi.fn(), toggle: vi.fn(),
    openExport: vi.fn(), exportWorkspace: vi.fn(), runDeck: vi.fn(),
    outputs: [] as { channel: { id: string }; status: { kind: string } }[],
    content: { presentations: [] as { id: string }[], lyrics: [] as { id: string }[],
      presentationThemes: [] as { id: string }[], lyricThemes: [] as { id: string }[], overlayThemes: [] as { id: string }[],
      overlays: [] as { id: string }[], stages: [] as { id: string }[], automations: [] as { id: string }[] },
    clipboardAvailable: false,
    readClipboard: vi.fn<() => Promise<string>>(),
  };
});
vi.mock('@renderer/runtime/cast-gateway', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/runtime/cast-gateway')>(),
  castApi: {
    get platform() { return fixture.platform; },
    updateAppMenuState: fixture.updateMenu,
    onAppMenuCommand: (listener: (message: AppMenuEventPayloads['command']) => void) => {
      fixture.listener = listener;
      return () => { fixture.listener = null; fixture.unsubscribe(); };
    },
    readClipboardText: fixture.readClipboard,
  },
}));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({
  undo: fixture.undo, redo: fixture.redo, canUndo: fixture.canUndo, canRedo: fixture.canRedo,
  undoLabel: 'Undo rename playlist', redoLabel: null,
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
  useDeckShortcutTarget: () => fixture.deckTargets, runDeckItemShortcut: fixture.runDeck,
  useBundleImport: () => ({ actions: { chooseAndReview: fixture.review } }),
  openExportDialog: fixture.openExport, openWorkspaceExportDialog: fixture.exportWorkspace,
}));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => fixture.content }));
vi.mock('@renderer/contexts/command-palette-context', () => ({ useCommandPalette: () => ({ open: fixture.openPalette }) }));
vi.mock('@renderer/hooks/use-clear-all-output', () => ({ useClearAllOutput: () => fixture.clear }));
vi.mock('@renderer/contexts/element/use-element-history', () => ({ hasClipboardContent: () => fixture.clipboardAvailable }));

function send(commandId: AppMenuCommandId, source: 'menu' | 'accelerator' = 'menu') {
  act(() => { fixture.listener?.({ commandId, source }); });
}
function element(tag: 'input' | 'button' | 'div', attributes: Record<string, string> = {}, parent = document.body) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  parent.append(node);
  return node;
}
function focus(node: HTMLElement) { act(() => node.focus()); }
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
  fixture.elements.effectiveElements = [];
  fixture.outputs = [];
  fixture.deckTargets = null;
  fixture.clipboardAvailable = false;
  for (const items of Object.values(fixture.content)) items.length = 0;
  Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => false) });
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'execCommand');
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
});

it('routes File actions to the visible selection and exports all supported kinds', () => {
  const view = renderHook(useAppMenu);
  send('file.reviewFile');
  send('file.newPresentation');
  send('file.newLyric');
  send('file.newPlaylist');
  send('file.newSeparator');
  send('file.newSlide');
  expect(fixture.review).toHaveBeenCalledOnce();
  expect(fixture.navigation.createPresentation).toHaveBeenCalledOnce();
  expect(fixture.openLyric).toHaveBeenCalledOnce();
  expect(fixture.navigation.createPlaylist).toHaveBeenCalledOnce();
  expect(fixture.navigation.createSeparator).not.toHaveBeenCalled();
  expect(fixture.slides.createSlide).not.toHaveBeenCalled();

  fixture.navigation.currentItem = { title: 'Song' };
  fixture.navigation.currentItemRef = { type: 'presentation', id: 'current' };
  fixture.navigation.currentPlaylistId = 'playlist';
  fixture.deckTargets = [{ type: 'presentation', id: 'selected' }];
  fixture.content.overlays.push({ id: 'overlay' });
  view.rerender();
  expect(menuState()).toMatchObject({ canExportWorkspace: true, canExportCurrentItem: true });
  send('file.exportCurrentItem');
  expect(fixture.runDeck).toHaveBeenCalledWith('export');
  fixture.deckTargets = [];
  view.rerender();
  send('file.exportCurrentItem');
  expect(fixture.openExport).not.toHaveBeenCalled();
  expect(fixture.runDeck).toHaveBeenCalledOnce();
  fixture.deckTargets = null;
  view.rerender();
  send('file.exportCurrentItem');
  send('file.exportWorkspace');
  send('file.newSeparator');
  send('file.newSlide');
  expect(fixture.openExport).toHaveBeenCalledWith([{ type: 'presentation', id: 'current' }]);
  expect(fixture.exportWorkspace).toHaveBeenCalledOnce();
  expect(fixture.navigation.createSeparator).toHaveBeenCalledOnce();
  expect(fixture.slides.createSlide).toHaveBeenCalledOnce();
});

it.each(['darwin', 'win32', 'linux'])('matches only exact %s File chords and suppresses accelerator echoes', platform => {
  fixture.platform = platform;
  renderHook(useAppMenu);
  const mac = platform === 'darwin';
  const mod = { metaKey: mac, ctrlKey: !mac };
  expect(fireEvent.keyDown(window, { key: 'o', ...mod })).toBe(false);
  expect(fixture.review).toHaveBeenCalledOnce();
  send('file.reviewFile', 'accelerator');
  expect(fixture.review).toHaveBeenCalledOnce();
  // Explicit menu clicks are always honored, even immediately after a key.
  send('file.reviewFile');
  expect(fixture.review).toHaveBeenCalledTimes(2);
  for (const modifiers of [
    { ...mod, altKey: true }, { ...mod, shiftKey: true }, { metaKey: true, ctrlKey: true },
    { metaKey: !mac, ctrlKey: mac },
  ]) expect(fireEvent.keyDown(window, { key: 'o', ...modifiers })).toBe(true);
  expect(fixture.review).toHaveBeenCalledTimes(2);
});

it('blocks File keys in text, other bins, dialogs, and Stream while allowing Deck and playlist rows', () => {
  const view = renderHook(useAppMenu);
  const mod = { ctrlKey: true };
  const input = element('input');
  focus(input);
  fireEvent.keyDown(input, { key: 'o', ...mod });
  send('file.reviewFile', 'accelerator');
  const assets = element('div', { 'data-shortcut-panel': 'assets', tabindex: '-1' });
  focus(assets);
  fireEvent.keyDown(assets, { key: 'o', ...mod });
  send('file.reviewFile', 'accelerator');
  const row = element('button', { 'data-shortcuts-scope': 'ignore', 'data-file-shortcuts': 'allow' });
  focus(row);
  expect(fireEvent.keyDown(row, { key: 'o', ...mod })).toBe(false);
  expect(fixture.review).toHaveBeenCalledOnce();
  fixture.workbench.overlayStack.stack = ['dialog'];
  view.rerender();
  fireEvent.keyDown(row, { key: 'o', ...mod });
  send('file.reviewFile');
  expect(fixture.review).toHaveBeenCalledOnce();
  fixture.workbench.overlayStack.stack = [];
  fixture.workbench.state.workbenchMode = 'stream';
  view.rerender();
  fireEvent.keyDown(row, { key: 'o', ...mod });
  send('file.newPresentation');
  expect(fixture.navigation.createPresentation).not.toHaveBeenCalled();
  expect(fixture.review).toHaveBeenCalledOnce();
});

it('leaves embedded browser interaction and dragging in control of keys and menu commands', () => {
  renderHook(useAppMenu);
  const browser = element('div', { class: 'browser-interaction-region', tabindex: '-1' });
  focus(browser);
  fireEvent.keyDown(browser, { key: 'o', ctrlKey: true });
  send('file.reviewFile', 'accelerator');
  send('app.openShortcuts');
  expect(fixture.review).not.toHaveBeenCalled();
  expect(fixture.workbench.actions.setSettingsTab).not.toHaveBeenCalled();
  focus(element('button'));
  const drag = element('div', { 'data-sortable-dragging': 'true' });
  send('file.reviewFile');
  fireEvent.keyDown(window, { key: 'o', ctrlKey: true });
  expect(fixture.review).not.toHaveBeenCalled();
  drag.remove();
});

it('opens Shortcuts once and keeps playback on Show', () => {
  const view = renderHook(useAppMenu);
  send('app.openShortcuts');
  expect(fixture.workbench.actions.setSettingsTab).toHaveBeenCalledWith('shortcuts');
  expect(fixture.workbench.actions.setWorkbenchMode).toHaveBeenCalledWith('settings');
  send('playback.takeSlide');
  expect(fixture.slides.takeSlide).not.toHaveBeenCalled();
  fixture.slides.currentSlide = { id: 'slide' };
  fixture.slides.slides = [{ id: 'slide' }, { id: 'next' }];
  fixture.slides.currentSlideIndex = 0;
  fixture.outputs = [{ channel: { id: 'stage' }, status: { kind: 'off' } }];
  view.rerender();
  send('playback.takeSlide');
  send('playback.nextSlide');
  send('playback.clearAllLayers');
  send('playback.toggleStageOutput');
  expect(fixture.slides.takeSlide).toHaveBeenCalledOnce();
  expect(fixture.slides.goNext).toHaveBeenCalledOnce();
  expect(fixture.clear).toHaveBeenCalledOnce();
  expect(fixture.toggle).toHaveBeenCalledWith('stage');
  fixture.workbench.state.workbenchMode = 'stream';
  view.rerender();
  send('playback.takeSlide');
  send('playback.clearAllLayers');
  send('playback.toggleStageOutput');
  expect(fixture.slides.takeSlide).toHaveBeenCalledOnce();
  expect(fixture.clear).toHaveBeenCalledOnce();
  expect(fixture.toggle).toHaveBeenCalledOnce();
});

it('targets canvas edits only with canvas focus, and never deletes a slide as a fallback', () => {
  fixture.slides.currentSlide = { id: 'slide' };
  fixture.elements.selectedElementIds = ['shape'];
  fixture.elements.effectiveElements = [{ id: 'shape', payload: {} }];
  fixture.workbench.state.workbenchMode = 'item-editor';
  renderHook(useAppMenu);
  const canvas = element('div', { 'data-shortcut-panel': 'canvas', tabindex: '-1' });
  focus(canvas);
  expect(menuState()).toMatchObject({ canDuplicate: true, canDelete: true, canSelectAll: true });
  send('edit.duplicate');
  send('edit.delete');
  send('edit.copy');
  send('edit.selectAll');
  expect(fixture.elements.duplicateSelection).toHaveBeenCalledOnce();
  expect(fixture.elements.deleteSelected).toHaveBeenCalledOnce();
  expect(fixture.elements.copySelection).toHaveBeenCalledOnce();
  expect(fixture.elements.selectElements).toHaveBeenCalledWith(['shape']);
  focus(element('button'));
  send('edit.delete');
  send('edit.duplicate');
  expect(menuState()).toMatchObject({ canDuplicate: false, canDelete: false });
  expect(fixture.elements.deleteSelected).toHaveBeenCalledOnce();
});

it('uses local workspace history and save, with no fallback to Cast history', async () => {
  fixture.workbench.state.workbenchMode = 'stream';
  const localUndo = vi.fn(async () => undefined);
  const scene = vi.fn(async () => undefined);
  const stop = setWorkspaceMenu('stream', {
    ownsHistory: true, undoLabel: 'Undo rename scene',
    actions: { 'edit.undo': localUndo, 'file.newScene': scene },
  });
  const view = renderHook(useAppMenu);
  expect(menuState()).toMatchObject({ canUndo: true, canRedo: false, undoLabel: 'Undo rename scene', canCreateStreamScene: true });
  send('edit.undo');
  send('edit.redo');
  send('file.newScene');
  expect(localUndo).toHaveBeenCalledOnce();
  expect(scene).toHaveBeenCalledOnce();
  expect(fixture.undo).not.toHaveBeenCalled();
  expect(fixture.redo).not.toHaveBeenCalled();
  view.unmount();
  stop();

  const save = vi.fn(async () => undefined);
  const end = setWorkspaceMenu('automation-editor', { ownsHistory: true, actions: { 'file.save': save } });
  fixture.workbench.state.workbenchMode = 'automation-editor';
  renderHook(useAppMenu);
  send('file.save');
  send('edit.undo');
  expect(save).toHaveBeenCalledOnce();
  expect(fixture.undo).not.toHaveBeenCalled();
  cleanup();
  end();
});

it('keeps text editing native and suppresses commands behind dialogs', async () => {
  const view = renderHook(useAppMenu);
  const input = element('input') as HTMLInputElement;
  input.value = 'hello';
  focus(input);
  send('edit.undo');
  send('edit.cut');
  expect(document.execCommand).toHaveBeenCalledWith('undo', false, undefined);
  expect(document.execCommand).toHaveBeenCalledWith('cut', false, undefined);
  input.readOnly = true;
  const before = vi.mocked(document.execCommand).mock.calls.length;
  send('edit.undo');
  send('edit.cut');
  await act(async () => { fixture.listener?.({ commandId: 'edit.paste', source: 'menu' }); });
  expect(vi.mocked(document.execCommand).mock.calls).toHaveLength(before);
  expect(fixture.undo).not.toHaveBeenCalled();
  focus(element('button'));
  fixture.workbench.overlayStack.stack = ['dialog'];
  view.rerender();
  send('edit.undo');
  send('playback.clearAllLayers');
  expect(fixture.undo).not.toHaveBeenCalled();
  expect(fixture.clear).not.toHaveBeenCalled();
});

it('routes focused selection actions to the containing panel only', () => {
  const duplicate = vi.fn();
  function Panel() {
    const ref = useRef<HTMLDivElement>(null);
    useFocusedMenuActions(ref, { 'edit.duplicate': duplicate });
    return <div ref={ref} tabIndex={-1} />;
  }
  const view = renderHook(() => { useAppMenu(); });
  // A registration is exercised in a separate mounted panel.
  const panel = render(<Panel />);
  focus(panel.container.firstElementChild as HTMLElement);
  expect(menuState().canDuplicate).toBe(true);
  send('edit.duplicate');
  expect(duplicate).toHaveBeenCalledOnce();
  focus(element('button'));
  send('edit.duplicate');
  expect(duplicate).toHaveBeenCalledOnce();
  panel.unmount();
  view.unmount();
});
