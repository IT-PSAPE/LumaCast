// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { menuCommandClaimRegistry, setWorkspaceMenu } from '@lumacast/commands';
import { useKeyboardShortcuts } from '@renderer/application/use-keyboard-shortcuts';

const fixture = vi.hoisted(() => {
  const operation = () => vi.fn(async () => undefined);
  return {
    mode: 'item-editor', overlay: [] as string[],
    elements: {
      selectedElementId: 'visible' as string | null,
      effectiveElements: [
        { id: 'visible', payload: {} }, { id: 'locked', payload: { locked: true } },
        { id: 'hidden', payload: { visible: false } },
      ],
      selectElements: vi.fn(), clearSelection: vi.fn(), copySelection: vi.fn(),
      cutSelection: operation(), pasteSelection: operation(), duplicateSelection: operation(),
      groupSelection: operation(), ungroupSelection: operation(), undo: operation(), redo: operation(),
      deleteSelected: operation(), nudgeSelection: vi.fn(async (_dx: number, _dy: number, _batch?: string) => undefined),
    },
    slides: { slides: [{ id: 's1' }, { id: 's2' }], currentSlide: { id: 's1' },
      activateSlide: vi.fn(), takeSlide: vi.fn(), goNext: vi.fn(), goPrev: vi.fn(), deleteSlide: operation() },
    status: vi.fn(), globalUndo: operation(), globalRedo: operation(), palette: vi.fn(), view: vi.fn(), clear: vi.fn(),
    setWorkbenchMode: vi.fn(), setSettingsTab: vi.fn(),
  };
});
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ setStatusText: fixture.status, undo: fixture.globalUndo, redo: fixture.globalRedo }) }));
vi.mock('@renderer/contexts/slide-context', () => ({ useSlides: () => fixture.slides }));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({ useElements: () => fixture.elements }));
vi.mock('@renderer/features/agent', () => ({ useAgentChatOpen: () => false, useAgentChatActions: () => ({ toggle: vi.fn() }) }));
vi.mock('@renderer/features/items', () => ({ useDeckBrowser: () => ({ setSlideBrowserMode: fixture.view }) }));
vi.mock('@renderer/hooks/use-clear-all-output', () => ({ useClearAllOutput: () => fixture.clear }));
vi.mock('@renderer/contexts/command-palette-context', () => ({ useCommandPalette: () => ({ open: fixture.palette }) }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({
  state: { workbenchMode: fixture.mode }, actions: { setWorkbenchMode: fixture.setWorkbenchMode, setSettingsTab: fixture.setSettingsTab }, overlayStack: { stack: fixture.overlay },
}) }));

function press(key: string, modifiers: KeyboardEventInit = {}, panelName?: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
  const name = panelName ?? (fixture.mode === 'show' ? 'slide-browser' : 'canvas');
  let panel = document.querySelector<HTMLElement>(`[data-shortcut-panel="${name}"]`);
  if (!panel) {
    panel = document.createElement('div');
    panel.dataset.shortcutPanel = name;
    panel.tabIndex = -1;
    document.body.append(panel);
  }
  fireEvent(panel, event);
  return event.defaultPrevented;
}
beforeEach(() => {
  vi.clearAllMocks();
  menuCommandClaimRegistry.reset();
  fixture.mode = 'item-editor';
  fixture.overlay = [];
  fixture.elements.selectedElementId = 'visible';
});
afterEach(() => { cleanup(); menuCommandClaimRegistry.reset(); });

it('selects visible unlocked elements and routes editing chords to the canvas', async () => {
  renderHook(useKeyboardShortcuts);
  expect(press('a', { ctrlKey: true })).toBe(true);
  expect(fixture.elements.selectElements).toHaveBeenCalledWith(['visible']);
  expect(press('c', { ctrlKey: true })).toBe(true);
  expect(press('x', { ctrlKey: true })).toBe(true);
  expect(press('v', { ctrlKey: true })).toBe(true);
  expect(press('d', { ctrlKey: true })).toBe(true);
  expect(press('g', { ctrlKey: true })).toBe(true);
  expect(press('g', { ctrlKey: true, shiftKey: true })).toBe(true);
  expect(press('z', { ctrlKey: true })).toBe(true);
  expect(press('z', { ctrlKey: true, shiftKey: true })).toBe(true);
  await act(async () => {});
  for (const operation of [fixture.elements.copySelection, fixture.elements.cutSelection, fixture.elements.pasteSelection,
    fixture.elements.duplicateSelection, fixture.elements.groupSelection, fixture.elements.ungroupSelection,
    fixture.elements.undo, fixture.elements.redo]) expect(operation).toHaveBeenCalledOnce();
  expect(fixture.globalUndo).not.toHaveBeenCalled();
});

it('moves selections by the requested distance and absorbs races with deleted elements', async () => {
  fixture.elements.nudgeSelection.mockRejectedValueOnce(new Error('element removed'));
  fixture.elements.deleteSelected.mockRejectedValueOnce(new Error('element removed'));
  renderHook(useKeyboardShortcuts);
  expect(press('ArrowRight', { shiftKey: true })).toBe(true);
  expect(press('ArrowLeft')).toBe(true);
  expect(press('ArrowUp', { shiftKey: true })).toBe(true);
  expect(press('ArrowDown')).toBe(true);
  expect(press('Delete')).toBe(true);
  expect(press('Escape')).toBe(true);
  await act(async () => {});
  expect(fixture.elements.nudgeSelection.mock.calls.map((call) => call.slice(0, 2))).toEqual([[10, 0], [-1, 0], [0, -10], [0, 1]]);
  expect(fixture.elements.deleteSelected).toHaveBeenCalledOnce();
  expect(fixture.elements.clearSelection).toHaveBeenCalledOnce();
});

it('groups repeated nudges until key release', async () => {
  renderHook(useKeyboardShortcuts);
  press('ArrowRight');
  press('ArrowRight', { repeat: true });
  const first = fixture.elements.nudgeSelection.mock.calls[0][2];
  expect(first).toBeTruthy();
  expect(fixture.elements.nudgeSelection.mock.calls[1][2]).toBe(first);
  const panel = document.querySelector<HTMLElement>('[data-shortcut-panel="canvas"]')!;
  fireEvent.keyUp(panel, { key: 'ArrowRight', bubbles: true });
  press('ArrowRight');
  expect(fixture.elements.nudgeSelection.mock.calls[2][2]).not.toBe(first);
  await act(async () => {});
});

it('keeps noncanvas editor undo in its draft, including when the draft is empty', async () => {
  const undoDraft = vi.fn();
  const redoDraft = vi.fn();
  const release = setWorkspaceMenu('item-editor', {
    ownsHistory: true,
    actions: { 'edit.undo': undoDraft, 'edit.redo': redoDraft },
  });
  try {
    const layers = document.createElement('div');
    layers.dataset.shortcutPanel = 'layers';
    layers.dataset.shortcutsScope = 'ignore';
    layers.tabIndex = -1;
    document.body.append(layers);
    renderHook(useKeyboardShortcuts);
    expect(press('z', { ctrlKey: true }, 'layers')).toBe(true);
    expect(press('z', { ctrlKey: true, shiftKey: true }, 'layers')).toBe(true);
    await act(async () => {});
    expect(undoDraft).toHaveBeenCalledOnce();
    expect(redoDraft).toHaveBeenCalledOnce();
    expect(fixture.globalUndo).not.toHaveBeenCalled();
    expect(fixture.globalRedo).not.toHaveBeenCalled();
    const field = document.createElement('input');
    layers.append(field);
    fireEvent.keyDown(field, { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    expect(undoDraft).toHaveBeenCalledOnce();
  } finally { release(); }

  const releaseEmpty = setWorkspaceMenu('item-editor', { ownsHistory: true, actions: {} });
  try {
    expect(press('z', { ctrlKey: true }, 'layers')).toBe(true);
    expect(press('z', { ctrlKey: true, shiftKey: true }, 'layers')).toBe(true);
    await act(async () => {});
    expect(fixture.globalUndo).not.toHaveBeenCalled();
    expect(fixture.globalRedo).not.toHaveBeenCalled();
  } finally { releaseEmpty(); }
});

it('does not fall back to slides without a focused canvas selection', () => {
  fixture.elements.selectedElementId = null;
  renderHook(useKeyboardShortcuts);
  expect(press('ArrowRight')).toBe(false);
  expect(press('2')).toBe(false);
  expect(press('Delete')).toBe(false);
  expect(press('1', { altKey: true })).toBe(false);
  expect(fixture.slides.activateSlide).not.toHaveBeenCalled();
  expect(fixture.slides.deleteSlide).not.toHaveBeenCalled();
});

it('switches layouts with macOS Option symbols without taking a slide on symbol or composition keys', () => {
  fixture.mode = 'show';
  renderHook(useKeyboardShortcuts);
  expect(press('¡', { code: 'Digit1', altKey: true })).toBe(true);
  expect(press('™', { code: 'Digit2', altKey: true })).toBe(true);
  expect(press('™', { code: 'Digit2', altKey: true, shiftKey: true })).toBe(false);
  expect(press('™', { code: 'Digit2', ctrlKey: true, altKey: true })).toBe(false);
  expect(press('¡', { code: 'Digit1' })).toBe(false);
  expect(press('1', { code: 'Digit1', isComposing: true })).toBe(false);
  expect(press('Enter', { isComposing: true })).toBe(false);
  expect(menuCommandClaimRegistry.consume('playback.takeSlide')).toBe(false);
  expect(fixture.view.mock.calls).toEqual([['grid'], ['list']]);
  expect(fixture.slides.activateSlide).not.toHaveBeenCalled();
  expect(fixture.slides.takeSlide).not.toHaveBeenCalled();
});

it('uses global undo and navigation on Show and isolates commands behind overlays', () => {
  fixture.mode = 'show';
  const view = renderHook(useKeyboardShortcuts);
  expect(press('z', { ctrlKey: true })).toBe(true);
  expect(press('z', { ctrlKey: true, shiftKey: true })).toBe(true);
  expect(press('ArrowRight')).toBe(true);
  expect(press('ArrowLeft')).toBe(true);
  expect(fixture.globalUndo).toHaveBeenCalledOnce();
  expect(fixture.globalRedo).toHaveBeenCalledOnce();
  expect(fixture.slides.goNext).toHaveBeenCalledOnce();
  expect(fixture.slides.goPrev).toHaveBeenCalledOnce();
  fixture.overlay = ['dialog'];
  view.rerender();
  expect(press('Enter')).toBe(false);
  expect(fixture.slides.takeSlide).not.toHaveBeenCalled();
  fixture.overlay = [];
  view.rerender();
  expect(press('k', { ctrlKey: true })).toBe(true);
  expect(press('Backspace', { ctrlKey: true, shiftKey: true })).toBe(true);
  expect(fixture.palette).toHaveBeenCalledOnce();
  expect(fixture.clear).toHaveBeenCalledOnce();
});

it.each(['item-editor', 'theme-editor', 'overlay-editor', 'stage-editor', 'automation-editor'])('uses committed Cast history on %s once its draft is saved', async mode => {
  fixture.mode = mode;
  const release = setWorkspaceMenu(mode as Parameters<typeof setWorkspaceMenu>[0], { ownsHistory: false, actions: {} });
  try {
    renderHook(useKeyboardShortcuts);
    expect(press('z', { ctrlKey: true })).toBe(true);
    expect(press('z', { ctrlKey: true, shiftKey: true })).toBe(true);
    await act(async () => {});
    expect(fixture.globalUndo).toHaveBeenCalledOnce();
    expect(fixture.globalRedo).toHaveBeenCalledOnce();
    expect(fixture.elements.undo).not.toHaveBeenCalled();
  } finally { release(); }
});
