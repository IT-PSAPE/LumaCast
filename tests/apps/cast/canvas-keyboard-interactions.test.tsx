// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import { ElementKeyboardLayer } from '../../../apps/cast/renderer/features/canvas/element-keyboard-layer';
import { describeElement, describeGeometry, describeSelection } from '../../../apps/cast/renderer/features/canvas/element-accessibility';
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { platform: 'darwin' } }));

function item(id: string, locked = false): SlideElement {
  return {
    id, slideId: 's', type: 'text', x: 10.5, y: 20.2, width: 18, height: 30, rotation: 45,
    opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
    payload: { text: id, fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left', locked },
  };
}

function setup(initial = [item('A'), item('B'), item('C')], selected = ['A']) {
  const nudge = vi.fn(async (_x: number, _y: number) => undefined);
  const commitUpdates = vi.fn(async () => undefined);
  const deletion = vi.fn<() => Promise<number>>(async () => 0);
  const beginTextEdit = vi.fn();
  let updateElements: (elements: SlideElement[]) => void = () => undefined;
  let select: (ids: string[]) => void = () => undefined;
  function Harness() {
    const [elements, setElements] = useState(initial);
    const [selection, setSelection] = useState(selected);
    updateElements = setElements;
    select = setSelection;
    return <>
      <button>Outside</button>
      <section data-shortcut-panel="canvas" aria-label="Canvas" tabIndex={-1}>
        <button>Toolbar</button>
        <input aria-label="Text" />
        <ElementKeyboardLayer elements={elements} selectedIds={selection}
          sceneOffsetX={5} sceneOffsetY={10} sceneScale={2}
          selectElements={setSelection} clearSelection={() => setSelection([])}
          nudge={nudge} commitUpdates={commitUpdates} deleteSelected={deletion} beginTextEdit={beginTextEdit} />
      </section>
    </>;
  }
  render(<Harness />);
  return { nudge, commitUpdates, deletion, beginTextEdit, updateElements: (elements: SlideElement[]) => updateElements(elements),
    select: (ids: string[]) => select(ids) };
}

const option = (name: string) => screen.getByRole('option', { name: new RegExp(name) });
afterEach(cleanup);

describe('canvas keyboard interactions', () => {
  it('resizes the pointer selection from the canvas and batches held keys', () => {
    const { commitUpdates, nudge, select } = setup([item('A'), item('B'), item('C', true)]);
    const canvas = screen.getByLabelText('Canvas');
    canvas.focus();
    act(() => select(['B', 'C']));
    fireEvent.keyDown(canvas, { key: 'ArrowRight', altKey: true });
    fireEvent.keyDown(canvas, { key: 'ArrowRight', altKey: true, repeat: true });
    expect(commitUpdates).toHaveBeenCalledTimes(2);
    expect(commitUpdates).toHaveBeenCalledWith([{ id: 'B', width: 19, height: 30 }], true, expect.any(String));
    expect(commitUpdates.mock.calls[0]).toEqual(commitUpdates.mock.calls[1]);
    fireEvent.keyUp(canvas, { key: 'ArrowRight' });
    fireEvent.keyDown(canvas, { key: 'ArrowDown', altKey: true, shiftKey: true });
    expect(commitUpdates).toHaveBeenLastCalledWith([{ id: 'B', width: 18, height: 40 }], true, expect.any(String));
    expect(nudge).not.toHaveBeenCalled();
  });

  it('navigates from the current selection, even when keyboard focus was on a different object', () => {
    const { select } = setup();
    const canvas = screen.getByLabelText('Canvas');
    option('A').focus();
    canvas.focus();
    act(() => select(['B']));
    fireEvent.keyDown(canvas, { key: 'PageDown' });
    expect(document.activeElement).toBe(option('C'));
    expect(option('C').getAttribute('aria-selected')).toBe('true');
    canvas.focus();
    fireEvent.keyDown(canvas, { key: 'Home' });
    expect(document.activeElement).toBe(option('A'));
    canvas.focus();
    fireEvent.keyDown(canvas, { key: 'End' });
    expect(document.activeElement).toBe(option('C'));
    canvas.focus();
    fireEvent.keyDown(canvas, { key: 'PageUp' });
    expect(document.activeElement).toBe(option('B'));
  });

  it('can start a selection from either end of the canvas without resizing an unselected object', () => {
    const { select, commitUpdates } = setup([item('A'), item('B')], []);
    const canvas = screen.getByLabelText('Canvas');
    canvas.focus();
    fireEvent.keyDown(canvas, { key: 'ArrowRight', altKey: true });
    expect(commitUpdates).not.toHaveBeenCalled();
    expect(screen.queryByRole('option', { selected: true })).toBeNull();
    fireEvent.keyDown(canvas, { key: 'Enter' });
    expect(option('A').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(canvas, { key: ' ', shiftKey: true });
    expect(screen.queryByRole('option', { selected: true })).toBeNull();
    fireEvent.keyDown(canvas, { key: 'PageDown' });
    expect(document.activeElement).toBe(option('A'));
    canvas.focus();
    act(() => select([]));
    fireEvent.keyDown(canvas, { key: 'PageUp' });
    expect(document.activeElement).toBe(option('B'));
  });

  it('leaves nested controls, modified navigation and active drags alone', () => {
    const { commitUpdates } = setup();
    const canvas = screen.getByLabelText('Canvas');
    for (const target of [screen.getByRole('button', { name: 'Toolbar' }), screen.getByLabelText('Text')]) {
      target.focus();
      fireEvent.keyDown(target, { key: 'ArrowRight', altKey: true });
      fireEvent.keyDown(target, { key: 'End' });
      expect(document.activeElement).toBe(target);
    }
    canvas.focus();
    fireEvent.keyDown(canvas, { key: 'End', shiftKey: true });
    fireEvent.keyDown(canvas, { key: 'ArrowDown', altKey: true, ctrlKey: true });
    fireEvent.keyDown(canvas, { key: 'ArrowRight', altKey: true, isComposing: true });
    canvas.setAttribute('data-sortable-dragging', '');
    fireEvent.keyDown(canvas, { key: 'ArrowRight', altKey: true });
    fireEvent.keyDown(canvas, { key: 'PageDown' });
    expect(document.activeElement).toBe(canvas);
    expect(commitUpdates).not.toHaveBeenCalled();
  });

  it('opens selected editable text only on exact Mod+Enter', () => {
    const { beginTextEdit } = setup();
    fireEvent.keyDown(option('A'), { key: 'Enter', metaKey: true, ctrlKey: true });
    fireEvent.keyDown(option('A'), { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(option('A'), { key: 'Enter', metaKey: true, shiftKey: true });
    fireEvent.keyDown(option('A'), { key: 'Enter', metaKey: true, repeat: true });
    expect(beginTextEdit).not.toHaveBeenCalled();
    fireEvent.keyDown(option('A'), { key: 'Enter', metaKey: true });
    expect(beginTextEdit).toHaveBeenCalledWith('A');
  });

  it('passes a picture on Mod+Enter, but not a locked one', () => {
    const picture = (id: string, locked: boolean): SlideElement => ({ ...item(id), type: 'image', payload: { src: `${id}.png`, locked } });
    const { beginTextEdit, select } = setup([picture('A', false), picture('B', true)]);
    const [first, second] = screen.getAllByRole('option') as [HTMLElement, HTMLElement];
    fireEvent.keyDown(first, { key: 'Enter', metaKey: true });
    act(() => select(['B']));
    fireEvent.keyDown(second, { key: 'Enter', metaKey: true });
    expect(beginTextEdit.mock.calls).toEqual([['A']]);
  });

  it('does not move a hidden or locked selection', () => {
    const hidden = { ...item('A'), payload: { ...item('A').payload, visible: false } };
    const { nudge, commitUpdates } = setup([hidden, item('B', true)], ['A', 'B']);
    fireEvent.keyDown(option('A'), { key: 'ArrowRight' });
    fireEvent.keyDown(option('A'), { key: 'ArrowRight', altKey: true });
    expect(nudge).not.toHaveBeenCalled();
    expect(commitUpdates).not.toHaveBeenCalled();
  });
  it('describes layer names, visibility, locking and rounded geometry', () => {
    const named = { ...item('A'), payload: { ...item('A').payload, name: '  Title  ', locked: true, visible: false } };
    expect(describeElement(named)).toBe('Text element: Title (locked, hidden)');
    expect(describeGeometry(named)).toBe('Text element: Title (locked, hidden), position 11, 20, size 18 by 30');
    expect(describeSelection([named, item('B')], [])).toBe('Selection cleared');
    expect(describeSelection([named, item('B')], ['A', 'B'])).toBe('2 elements selected');
    expect(describeSelection([named, item('B')], ['B'])).toBe('Text element: B, selected, 2 of 2');
    expect(describeElement({ ...item('A'), type: 'shape', payload: { fillColor: '#fff', borderColor: '#000', borderWidth: 1, borderRadius: 0 } }))
      .toBe('Shape element');
  });

  it('moves focus and selection through page and boundary navigation', () => {
    setup();
    option('A').focus();
    fireEvent.keyDown(option('A'), { key: 'PageUp' });
    expect(document.activeElement).toBe(option('A'));
    fireEvent.keyDown(option('A'), { key: 'End' });
    expect(document.activeElement).toBe(option('C'));
    expect(option('C').getAttribute('aria-selected')).toBe('true');
    expect(option('C').tabIndex).toBe(0);
    fireEvent.keyDown(option('C'), { key: 'PageDown' });
    fireEvent.keyDown(option('C'), { key: 'PageUp' });
    expect(document.activeElement).toBe(option('B'));
    fireEvent.keyDown(option('B'), { key: 'Home' });
    expect(document.activeElement).toBe(option('A'));
    fireEvent.keyDown(option('A'), { key: 'Escape' });
    expect(option('A').getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('status').textContent).toBe('Selection cleared');
    fireEvent.keyDown(option('B'), { key: 'Enter' });
    expect(option('B').getAttribute('aria-selected')).toBe('true');
  });

  it('selects before moving, scales keyboard steps and clamps resizing', async () => {
    const { nudge, commitUpdates } = setup([item('A'), item('B', true)], ['A', 'B']);
    fireEvent.keyDown(option('A'), { key: 'ArrowLeft', altKey: true, shiftKey: true });
    fireEvent.keyUp(option('A'), { key: 'ArrowLeft', altKey: true, shiftKey: true });
    expect(commitUpdates).toHaveBeenCalledWith([{ id: 'A', width: 16, height: 30 }], true, expect.any(String));
    fireEvent.keyDown(option('B'), { key: 'ArrowDown', shiftKey: true });
    fireEvent.keyUp(option('B'), { key: 'ArrowDown', shiftKey: true });
    await waitFor(() => expect(nudge).toHaveBeenCalledWith(0, 10, expect.any(String)));
    fireEvent.keyDown(option('A'), { key: 'Escape' });
    fireEvent.keyDown(option('A'), { key: 'ArrowRight' });
    fireEvent.keyUp(option('A'), { key: 'ArrowRight' });
    expect(nudge).toHaveBeenCalledTimes(1);
    expect(option('A').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(option('A'), { key: 'ArrowRight' });
    await waitFor(() => expect(nudge).toHaveBeenLastCalledWith(1, 0, expect.any(String)));
  });

  it('reports locked deletion and recovers from a failed deletion', async () => {
    const { deletion } = setup([item('A', true)], ['A']);
    deletion.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(0);
    fireEvent.keyDown(option('A'), { key: 'Delete' });
    await act(async () => {});
    fireEvent.keyDown(option('A'), { key: 'Backspace' });
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/locked/));
    expect(deletion).toHaveBeenCalledTimes(2);
  });

  it('recovers from failed moves and resizes without announcing a successful move', async () => {
    const { nudge, commitUpdates } = setup();
    nudge.mockRejectedValueOnce(new Error('move failed'));
    commitUpdates.mockRejectedValueOnce(new Error('resize failed'));
    await act(async () => {
      fireEvent.keyDown(option('A'), { key: 'ArrowRight' });
      fireEvent.keyUp(option('A'), { key: 'ArrowRight' });
      fireEvent.keyDown(option('A'), { key: 'ArrowRight', altKey: true });
      fireEvent.keyUp(option('A'), { key: 'ArrowRight', altKey: true });
    });
    expect(screen.getByRole('status').textContent).not.toMatch(/position/);
    fireEvent.keyDown(option('A'), { key: 'ArrowDown' });
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/position 11, 21/));
    expect(nudge).toHaveBeenCalledTimes(2);
    expect(commitUpdates).toHaveBeenCalledOnce();
  });

  it('focuses the previous element after deleting the last option', async () => {
    const { deletion, updateElements } = setup([item('A'), item('B'), item('C')], ['C']);
    deletion.mockResolvedValueOnce(1);
    option('C').focus();
    fireEvent.keyDown(option('C'), { key: 'Delete' });
    act(() => updateElements([item('A'), item('B')]));
    await waitFor(() => expect(document.activeElement).toBe(option('B')));
    expect(deletion).toHaveBeenCalledOnce();
  });

  it('keeps focus outside the canvas when a pending deletion completes', async () => {
    const { deletion, updateElements } = setup();
    let resolve!: (count: number) => void;
    deletion.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    option('A').focus();
    fireEvent.keyDown(option('A'), { key: 'Delete' });
    fireEvent.keyDown(option('A'), { key: 'Delete' });
    expect(deletion).toHaveBeenCalledOnce();
    const outside = screen.getByRole('button', { name: 'Outside' });
    outside.focus();
    act(() => updateElements([item('B'), item('C')]));
    await act(async () => resolve(1));
    expect(document.activeElement).toBe(outside);
    expect(screen.getByRole('status').textContent).toMatch(/Deleted Text element: A/);
  });
});
