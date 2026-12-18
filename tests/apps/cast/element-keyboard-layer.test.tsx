// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { menuCommandClaimRegistry, type AppMenuCommandId } from '@lumacast/commands';
import type { SlideElement } from '@lumacast/composition';
import { ElementKeyboardLayer } from '../../../apps/cast/renderer/features/canvas/element-keyboard-layer';
import { useKeyboardShortcuts } from '../../../apps/cast/renderer/application/use-keyboard-shortcuts';
import {
  consumeLiveMenuClaim, noteMenuCommandKeydown, resetMenuCommandKeydownHistory,
} from '../../../apps/cast/renderer/utils/menu-editable';

const appActions = vi.hoisted(() => ({
  take: vi.fn(), next: vi.fn(), deleteSlide: vi.fn(), clearAll: vi.fn(),
  deleteElements: vi.fn(async () => 0), clearSelection: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ setStatusText: vi.fn(), undo: vi.fn(), redo: vi.fn() }),
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    slides: [{ id: 'slide' }], currentSlide: { id: 'slide' }, activateSlide: vi.fn(),
    takeSlide: appActions.take, goNext: appActions.next, goPrev: vi.fn(), deleteSlide: appActions.deleteSlide,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({
    selectedElementId: 'First', effectiveElements: [], selectElements: vi.fn(),
    clearSelection: appActions.clearSelection, deleteSelected: appActions.deleteElements, nudgeSelection: vi.fn(),
    copySelection: vi.fn(), cutSelection: vi.fn(), pasteSelection: vi.fn(),
    duplicateSelection: vi.fn(), groupSelection: vi.fn(), ungroupSelection: vi.fn(),
    undo: vi.fn(), redo: vi.fn(),
  }),
}));
vi.mock('../../../apps/cast/renderer/features/items', () => ({
  useDeckBrowser: () => ({ setSlideBrowserMode: vi.fn() }),
}));
vi.mock('../../../apps/cast/renderer/hooks/use-clear-all-output', () => ({
  useClearAllOutput: () => appActions.clearAll,
}));
vi.mock('../../../apps/cast/renderer/contexts/command-palette-context', () => ({
  useCommandPalette: () => ({ open: vi.fn() }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: 'item-editor' }, overlayStack: { stack: [] } }),
}));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({ castApi: {} }));

function textElement(id: string, locked = false): SlideElement {
  return {
    id, slideId: 'slide', type: 'text', x: 10, y: 20, width: 100, height: 50,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
    payload: { text: id, fontFamily: 'Arial', fontSize: 20, color: '#ffffff', alignment: 'left', locked },
    createdAt: '2026-01-01', updatedAt: '2026-01-01',
  };
}

function setup(options: { elements?: SlideElement[]; selectedIds?: string[]; protectedIds?: string[] } = {}) {
  const initial = options.elements ?? [textElement('First'), textElement('Second')];
  const nudge = vi.fn(async (_dx: number, _dy: number) => undefined);
  const commitUpdates = vi.fn(async () => undefined);
  const deleteCall = vi.fn();
  const slideDelete = vi.fn();

  function Harness() {
    const [elements, setElements] = useState(initial);
    const [selectedIds, setSelectedIds] = useState(options.selectedIds ?? [initial[0].id]);
    async function deleteSelected() {
      deleteCall();
      const deletable = elements.filter((element) => selectedIds.includes(element.id)
        && !element.payload.locked && !options.protectedIds?.includes(element.id));
      if (deletable.length === 0) return 0;
      const deletedIds = new Set(deletable.map((element) => element.id));
      setElements((current) => current.filter((element) => !deletedIds.has(element.id)));
      setSelectedIds((current) => current.filter((id) => !deletedIds.has(id)));
      return deletable.length;
    }
    return (
      <div onKeyDown={(event) => { if (event.key === 'Delete' || event.key === 'Backspace') slideDelete(); }}>
        <ElementKeyboardLayer
          elements={elements} selectedIds={selectedIds}
          sceneOffsetX={0} sceneOffsetY={0} sceneScale={1}
          selectElements={setSelectedIds} clearSelection={() => setSelectedIds([])}
          nudge={nudge} commitUpdates={commitUpdates} deleteSelected={deleteSelected}
        />
      </div>
    );
  }
  render(<Harness />);
  return { nudge, commitUpdates, deleteCall, slideDelete };
}

function option(name: string) {
  return screen.getByRole('option', { name: new RegExp(name) });
}

beforeEach(() => {
  vi.clearAllMocks();
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
});
afterEach(() => {
  cleanup();
  window.removeEventListener('keydown', noteMenuCommandKeydown, true);
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
});

describe('canvas keyboard layer', () => {
  it.each<[string, AppMenuCommandId]>([
    ['Enter', 'playback.takeSlide'],
    ['Delete', 'edit.delete'],
    ['Backspace', 'edit.delete'],
    ['Escape', 'edit.clearSelection'],
    ['ArrowRight', 'playback.nextSlide'],
    ['ArrowLeft', 'playback.previousSlide'],
  ])('claims the native menu echo for %s', async (key, command) => {
    setup();
    fireEvent.keyDown(option('First'), { key });
    expect(menuCommandClaimRegistry.consume(command)).toBe(true);
    expect(menuCommandClaimRegistry.consume(command)).toBe(false);
  });

  it('does not claim unrelated menu commands for resize or page navigation', () => {
    const { commitUpdates } = setup();
    fireEvent.keyDown(option('First'), { key: 'ArrowRight', altKey: true });
    expect(commitUpdates).toHaveBeenCalledOnce();
    expect(menuCommandClaimRegistry.consume('playback.nextSlide')).toBe(false);
    fireEvent.keyDown(option('First'), { key: 'PageDown' });
    expect(document.activeElement).toBe(option('Second'));
    expect(menuCommandClaimRegistry.consume('playback.nextSlide')).toBe(false);
    expect(menuCommandClaimRegistry.consume('edit.delete')).toBe(false);
  });

  it.each(['option', 'listbox'] as const)('passes modified shortcuts through the %s without local actions', (targetType) => {
    const { deleteCall } = setup();
    const target = targetType === 'option' ? option('First') : screen.getByRole('listbox');
    const chords: [string, KeyboardEventInit][] = [
      ['Backspace', { ctrlKey: true }],
      ['Delete', { shiftKey: true }],
      ['Delete', { metaKey: true }],
      ['Backspace', { ctrlKey: true, shiftKey: true }],
      ['Backspace', { altKey: true }],
      ['Enter', { ctrlKey: true }],
      ['Enter', { shiftKey: true }],
      ['Enter', { metaKey: true }],
      ['Escape', { shiftKey: true }],
      ['Escape', { ctrlKey: true }],
    ];
    for (const [key, modifiers] of chords) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
      fireEvent(target, event);
      expect(event.defaultPrevented, key).toBe(false);
    }
    expect(deleteCall).not.toHaveBeenCalled();
    expect(menuCommandClaimRegistry.consume('edit.delete')).toBe(false);
    expect(menuCommandClaimRegistry.consume('playback.clearAllLayers')).toBe(false);
    expect(option('First').getAttribute('aria-selected')).toBe('true');
  });

  it.each([
    ['option', 'ctrlKey'],
    ['option', 'metaKey'],
    ['listbox', 'ctrlKey'],
    ['listbox', 'metaKey'],
  ] as const)('clears output once for %s with %s + Shift + Backspace', (targetType, modifier) => {
    window.addEventListener('keydown', noteMenuCommandKeydown, true);
    renderHook(useKeyboardShortcuts);
    const { deleteCall } = setup();
    const target = targetType === 'option' ? option('First') : screen.getByRole('listbox');
    const event = new KeyboardEvent('keydown', {
      key: 'Backspace', bubbles: true, cancelable: true, shiftKey: true, [modifier]: true,
    });
    fireEvent(target, event);
    expect(event.defaultPrevented).toBe(true);
    expect(appActions.clearAll).toHaveBeenCalledOnce();
    expect(consumeLiveMenuClaim('playback.clearAllLayers')).toBe(true);
    expect(consumeLiveMenuClaim('playback.clearAllLayers')).toBe(false);
    expect(menuCommandClaimRegistry.consume('edit.delete')).toBe(false);
    expect(deleteCall).not.toHaveBeenCalled();
    expect(appActions.deleteElements).not.toHaveBeenCalled();
    expect(appActions.deleteSlide).not.toHaveBeenCalled();
    expect(option('First').getAttribute('aria-selected')).toBe('true');
  });

  it.each(['option', 'listbox'] as const)('does not delete, take, or clear selection for unrelated modified keys on %s', (targetType) => {
    window.addEventListener('keydown', noteMenuCommandKeydown, true);
    renderHook(useKeyboardShortcuts);
    const { deleteCall } = setup();
    const target = targetType === 'option' ? option('First') : screen.getByRole('listbox');
    for (const [key, modifiers] of [
      ['Backspace', { ctrlKey: true }],
      ['Delete', { shiftKey: true }],
      ['Enter', { ctrlKey: true }],
      ['Enter', { shiftKey: true }],
      ['Escape', { shiftKey: true }],
    ] as const) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
      fireEvent(target, event);
      expect(event.defaultPrevented, key).toBe(false);
    }
    expect(appActions.take).not.toHaveBeenCalled();
    expect(appActions.clearAll).not.toHaveBeenCalled();
    expect(appActions.deleteElements).not.toHaveBeenCalled();
    expect(appActions.deleteSlide).not.toHaveBeenCalled();
    expect(appActions.clearSelection).not.toHaveBeenCalled();
    expect(deleteCall).not.toHaveBeenCalled();
    expect(consumeLiveMenuClaim('edit.delete')).toBe(false);
    expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
  });

  it.each(['shiftKey', 'ctrlKey', 'metaKey'] as const)('keeps %s + Space for multi-selection', (modifier) => {
    setup();
    fireEvent.keyDown(option('Second'), { key: ' ', [modifier]: true });
    expect(option('First').getAttribute('aria-selected')).toBe('true');
    expect(option('Second').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(option('Second'), { key: ' ', [modifier]: true });
    expect(option('Second').getAttribute('aria-selected')).toBe('false');
  });

  it.each<[string, AppMenuCommandId]>([
    ['Enter', 'playback.takeSlide'],
    ['Delete', 'edit.delete'],
    ['Escape', 'edit.clearSelection'],
    ['ArrowRight', 'playback.nextSlide'],
  ])('suppresses a single native echo with the app shortcuts mounted for %s', (key, command) => {
    window.addEventListener('keydown', noteMenuCommandKeydown, true);
    renderHook(useKeyboardShortcuts);
    setup();
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    fireEvent(option('First'), event);
    expect(event.defaultPrevented).toBe(true);
    expect(consumeLiveMenuClaim(command)).toBe(true);
    expect(consumeLiveMenuClaim(command)).toBe(false);
    expect(appActions.take).not.toHaveBeenCalled();
    expect(appActions.next).not.toHaveBeenCalled();
    expect(appActions.deleteSlide).not.toHaveBeenCalled();
  });

  it('focuses the next option after deleting and selects it before another deletion', async () => {
    const { deleteCall, slideDelete } = setup();
    option('First').focus();
    fireEvent.keyDown(option('First'), { key: 'Delete' });
    await waitFor(() => expect(document.activeElement).toBe(option('Second')));
    expect(screen.getByRole('status').textContent).toMatch(/Deleted Text element: First/);
    expect(option('Second').getAttribute('aria-selected')).toBe('false');
    fireEvent.keyDown(option('Second'), { key: 'Delete' });
    expect(option('Second').getAttribute('aria-selected')).toBe('true');
    expect(deleteCall).toHaveBeenCalledOnce();
    expect(slideDelete).not.toHaveBeenCalled();
  });

  it('focuses the listbox after the last deletion and blocks further slide deletion', async () => {
    const { deleteCall, slideDelete } = setup({ elements: [textElement('Only')] });
    option('Only').focus();
    fireEvent.keyDown(option('Only'), { key: 'Backspace' });
    const listbox = screen.getByRole('listbox', { name: 'Slide elements' });
    await waitFor(() => expect(document.activeElement).toBe(listbox));
    fireEvent.keyDown(listbox, { key: 'Backspace' });
    expect(menuCommandClaimRegistry.consume('edit.delete')).toBe(true);
    expect(deleteCall).toHaveBeenCalledOnce();
    expect(slideDelete).not.toHaveBeenCalled();
  });

  it('announces locked movement without a position', async () => {
    const { nudge } = setup({ elements: [textElement('Locked', true)] });
    fireEvent.keyDown(option('Locked'), { key: 'ArrowRight' });
    expect(nudge).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toMatch(/locked/i);
    expect(screen.getByRole('status').textContent).not.toMatch(/position/i);
  });

  it('announces the first unlocked target when the focused item is locked', async () => {
    const { nudge } = setup({
      elements: [textElement('Locked', true), textElement('Movable')],
      selectedIds: ['Locked', 'Movable'],
    });
    fireEvent.keyDown(option('Locked'), { key: 'ArrowRight' });
    expect(nudge).toHaveBeenCalledWith(1, 0);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Movable.*position 11, 20/));
  });

  it('does not announce deletion for protected text', async () => {
    const { deleteCall } = setup({ elements: [textElement('Lyrics')], protectedIds: ['Lyrics'] });
    fireEvent.keyDown(option('Lyrics'), { key: 'Delete' });
    await waitFor(() => expect(deleteCall).toHaveBeenCalledOnce());
    expect(screen.getByRole('status').textContent).not.toMatch(/Deleted/i);
    expect(option('Lyrics')).toBeTruthy();
  });
});
