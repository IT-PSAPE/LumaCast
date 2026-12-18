// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { menuCommandClaimRegistry } from '@lumacast/commands';
import { useKeyboardShortcuts } from '@renderer/application/use-keyboard-shortcuts';

const fixture = vi.hoisted(() => {
  const operation = () => vi.fn(async () => undefined);
  return {
    mode: 'item-editor', overlay: [] as string[],
    elements: {
      selectedElementId: 'shape' as string | null,
      effectiveElements: [
        { id: 'visible', payload: {} }, { id: 'locked', payload: { locked: true } },
        { id: 'hidden', payload: { visible: false } },
      ],
      selectElements: vi.fn(), clearSelection: vi.fn(), copySelection: vi.fn(),
      cutSelection: operation(), pasteSelection: operation(), duplicateSelection: operation(),
      groupSelection: operation(), ungroupSelection: operation(), undo: operation(), redo: operation(),
      deleteSelected: operation(), nudgeSelection: operation(),
    },
    slides: { slides: [{ id: 's1' }, { id: 's2' }], currentSlide: { id: 's1' },
      activateSlide: vi.fn(), takeSlide: vi.fn(), goNext: vi.fn(), goPrev: vi.fn(), deleteSlide: operation() },
    status: vi.fn(), globalUndo: operation(), globalRedo: operation(), palette: vi.fn(), view: vi.fn(), clear: vi.fn(),
  };
});
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ setStatusText: fixture.status, undo: fixture.globalUndo, redo: fixture.globalRedo }) }));
vi.mock('@renderer/contexts/slide-context', () => ({ useSlides: () => fixture.slides }));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({ useElements: () => fixture.elements }));
vi.mock('@renderer/features/items', () => ({ useDeckBrowser: () => ({ setSlideBrowserMode: fixture.view }) }));
vi.mock('@renderer/hooks/use-clear-all-output', () => ({ useClearAllOutput: () => fixture.clear }));
vi.mock('@renderer/contexts/command-palette-context', () => ({ useCommandPalette: () => ({ open: fixture.palette }) }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({
  state: { workbenchMode: fixture.mode }, overlayStack: { stack: fixture.overlay },
}) }));

function press(key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
  fireEvent(window, event);
  return event.defaultPrevented;
}
beforeEach(() => {
  vi.clearAllMocks();
  menuCommandClaimRegistry.reset();
  fixture.mode = 'item-editor';
  fixture.overlay = [];
  fixture.elements.selectedElementId = 'shape';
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
  expect(fixture.elements.nudgeSelection.mock.calls).toEqual([[10, 0], [-1, 0], [0, -10], [0, 1]]);
  expect(fixture.elements.deleteSelected).toHaveBeenCalledOnce();
  expect(fixture.elements.clearSelection).toHaveBeenCalledOnce();
});

it('leaves navigation unhandled without a selection and activates only existing slides', () => {
  fixture.elements.selectedElementId = null;
  renderHook(useKeyboardShortcuts);
  expect(press('ArrowRight')).toBe(false);
  expect(press('2')).toBe(true);
  expect(fixture.slides.activateSlide).toHaveBeenCalledWith(1);
  expect(press('3')).toBe(false);
  expect(press('Delete')).toBe(true);
  expect(fixture.slides.deleteSlide).toHaveBeenCalledWith('s1');
  expect(press('1', { altKey: true })).toBe(true);
  expect(press('2', { altKey: true })).toBe(true);
  expect(fixture.view.mock.calls).toEqual([['grid'], ['list']]);
  expect(fixture.status.mock.calls).toEqual([['View: Grid'], ['View: List']]);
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
  expect(menuCommandClaimRegistry.consume('playback.takeSlide')).toBe(true);
  expect(fixture.view.mock.calls).toEqual([['grid'], ['list']]);
  expect(fixture.slides.activateSlide).not.toHaveBeenCalled();
  expect(fixture.slides.takeSlide).not.toHaveBeenCalled();
});

it('uses global undo and navigation on Show and isolates commands behind overlays', () => {
  fixture.mode = 'show';
  const view = renderHook(useKeyboardShortcuts);
  expect(press('z', { metaKey: true })).toBe(true);
  expect(press('z', { metaKey: true, shiftKey: true })).toBe(true);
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
