// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { menuCommandClaimRegistry, type AppMenuCommandId } from '@lumacast/commands';
import type { SlideElement } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { ElementKeyboardLayer } from '../../../apps/cast/renderer/features/canvas/element-keyboard-layer';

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
  const nudge = vi.fn(async (_dx: number, _dy: number, _batchId?: string) => undefined);
  const commitUpdates = vi.fn(async (_updates: ElementUpdateInput[], _withHistory?: boolean, _batchId?: string) => undefined);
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
          nudge={nudge} commitUpdates={commitUpdates} deleteSelected={deleteSelected} beginTextEdit={vi.fn()}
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
});
afterEach(() => {
  cleanup();
  menuCommandClaimRegistry.reset();
});

describe('canvas keyboard layer', () => {
  it.each<[string, AppMenuCommandId]>([
    ['Enter', 'playback.takeSlide'],
    ['Delete', 'edit.delete'],
    ['Backspace', 'edit.delete'],
    ['Escape', 'edit.clearSelection'],
    ['ArrowRight', 'playback.nextSlide'],
    ['ArrowLeft', 'playback.previousSlide'],
  ])('does not claim a native menu command for plain %s', async (key, command) => {
    setup();
    fireEvent.keyDown(option('First'), { key });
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
      ['Enter', { shiftKey: true }],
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

  it('keeps Shift+Space for multi-selection', () => {
    const modifier = 'shiftKey';
    setup();
    fireEvent.keyDown(option('Second'), { key: ' ', [modifier]: true });
    expect(option('First').getAttribute('aria-selected')).toBe('true');
    expect(option('Second').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(option('Second'), { key: ' ', [modifier]: true });
    expect(option('Second').getAttribute('aria-selected')).toBe('false');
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
    expect(menuCommandClaimRegistry.consume('edit.delete')).toBe(false);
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
    expect(nudge).toHaveBeenCalledWith(1, 0, expect.any(String));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Movable.*position 11, 20/));
  });

  it('shares one draft history batch across held moves and resizes, then resets on release', () => {
    const { nudge, commitUpdates } = setup();
    const first = option('First');
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    fireEvent.keyDown(first, { key: 'ArrowRight', repeat: true });
    expect(nudge).toHaveBeenCalledTimes(2);
    expect(nudge.mock.calls[0][2]).toBe(nudge.mock.calls[1][2]);
    fireEvent.keyUp(first, { key: 'ArrowRight' });
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(nudge.mock.calls[2][2]).not.toBe(nudge.mock.calls[0][2]);
    fireEvent.keyUp(first, { key: 'ArrowRight' });
    fireEvent.keyDown(first, { key: 'ArrowRight', altKey: true });
    fireEvent.keyDown(first, { key: 'ArrowRight', altKey: true, repeat: true });
    expect(commitUpdates).toHaveBeenCalledTimes(2);
    expect(commitUpdates.mock.calls[0][2]).toBe(commitUpdates.mock.calls[1][2]);
    expect(commitUpdates.mock.calls[0][1]).toBe(true);
  });

  it('does not reinterpret a held arrow after modifiers change', () => {
    const { nudge, commitUpdates } = setup();
    const first = option('First');
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    fireEvent.keyDown(first, { key: 'Alt', altKey: true });
    fireEvent.keyDown(first, { key: 'ArrowRight', altKey: true, repeat: true });
    expect(nudge).toHaveBeenCalledOnce();
    expect(commitUpdates).not.toHaveBeenCalled();
  });

  it('does not announce deletion for protected text', async () => {
    const { deleteCall } = setup({ elements: [textElement('Lyrics')], protectedIds: ['Lyrics'] });
    fireEvent.keyDown(option('Lyrics'), { key: 'Delete' });
    await waitFor(() => expect(deleteCall).toHaveBeenCalledOnce());
    expect(screen.getByRole('status').textContent).not.toMatch(/Deleted/i);
    expect(option('Lyrics')).toBeTruthy();
  });
});
