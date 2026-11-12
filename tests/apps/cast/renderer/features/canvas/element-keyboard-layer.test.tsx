import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import { ElementKeyboardLayer } from '../../../../../../apps/cast/renderer/features/canvas/element-keyboard-layer';
import { describeElement, describeSelection } from '../../../../../../apps/cast/renderer/features/canvas/element-accessibility';

function makeElement(id: string, type: SlideElement['type'], payload: Record<string, unknown>, x = 100, y = 50): SlideElement {
  return { id, slideId: 's', type, x, y, width: 200, height: 80, rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '', payload } as unknown as SlideElement;
}

const ELEMENTS = [
  makeElement('a', 'text', { text: 'Welcome to the service everyone', format: 'plain' }),
  makeElement('b', 'shape', { fillColor: '#fff', borderColor: '#000', borderWidth: 0, borderRadius: 0 }),
  makeElement('c', 'image', { src: 'x', name: 'Logo', locked: true }),
];

function Harness(props: Partial<Parameters<typeof ElementKeyboardLayer>[0]> & { spies?: Record<string, (...args: never[]) => unknown> }) {
  const [selected, setSelected] = useState<string[]>([]);
  const spies = props.spies ?? {};
  return (
    <ElementKeyboardLayer
      elements={ELEMENTS}
      selectedIds={selected}
      sceneOffsetX={10}
      sceneOffsetY={20}
      sceneScale={0.5}
      selectElements={(ids) => { (spies.select as ((ids: string[]) => void) | undefined)?.(ids); setSelected(ids); }}
      clearSelection={() => { spies.clear?.(); setSelected([]); }}
      nudge={async (dx, dy) => { (spies.nudge as ((dx: number, dy: number) => void) | undefined)?.(dx, dy); }}
      commitUpdates={async (updates) => { (spies.commit as ((u: unknown) => void) | undefined)?.(updates); }}
      deleteSelected={async () => { spies.del?.(); }}
      {...props}
    />
  );
}

afterEach(cleanup);

describe('element accessibility names', () => {
  it('names text elements by their first words and other types by kind or layer name', () => {
    expect(describeElement(ELEMENTS[0])).toBe('Text element: Welcome to the service everyone');
    expect(describeElement(ELEMENTS[1])).toBe('Shape element');
    expect(describeElement(ELEMENTS[2])).toBe('Image element: Logo (locked)');
    expect(describeSelection(ELEMENTS, [])).toBe('Selection cleared');
    expect(describeSelection(ELEMENTS, ['b'])).toBe('Shape element, selected, 2 of 3');
    expect(describeSelection(ELEMENTS, ['a', 'b'])).toBe('2 elements selected');
  });
});

describe('ElementKeyboardLayer', () => {
  it('exposes a labelled multiselectable listbox of named options with one tab stop', () => {
    render(<Harness />);
    const list = screen.getByRole('listbox', { name: 'Slide elements' });
    expect(list).toHaveAttribute('aria-multiselectable', 'true');
    const options = screen.getAllByRole('option');
    expect(options.map((option) => option.getAttribute('aria-label'))).toEqual([
      'Text element: Welcome to the service everyone',
      'Shape element',
      'Image element: Logo (locked)',
    ]);
    expect(options.filter((option) => option.tabIndex === 0)).toHaveLength(1);
    expect(options[0].tabIndex).toBe(0);
  });

  it('positions each option over the element bounds in display coordinates', () => {
    render(<Harness />);
    const first = screen.getAllByRole('option')[0];
    expect(first.style.left).toBe('60px');
    expect(first.style.top).toBe('45px');
    expect(first.style.width).toBe('100px');
    expect(first.style.height).toBe('40px');
  });

  it('moves focus and selection with Page Down / Page Up / Home / End and announces it', async () => {
    render(<Harness />);
    const options = screen.getAllByRole('option');
    options[0].focus();
    fireEvent.keyDown(options[0], { key: 'PageDown' });
    expect(document.activeElement).toBe(options[1]);
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(options[1].tabIndex).toBe(0);
    expect(options[0].tabIndex).toBe(-1);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Shape element, selected, 2 of 3'));
    fireEvent.keyDown(options[1], { key: 'End' });
    expect(document.activeElement).toBe(options[2]);
    fireEvent.keyDown(options[2], { key: 'Home' });
    expect(document.activeElement).toBe(options[0]);
    fireEvent.keyDown(options[0], { key: 'PageUp' });
    expect(document.activeElement).toBe(options[0]);
  });

  it('nudges by 1px and by 10px with Shift', () => {
    const nudge = vi.fn();
    render(<Harness spies={{ nudge }} />);
    const option = screen.getAllByRole('option')[0];
    fireEvent.keyDown(option, { key: 'Enter' });
    fireEvent.keyDown(option, { key: 'ArrowRight' });
    fireEvent.keyDown(option, { key: 'ArrowUp', shiftKey: true });
    expect(nudge).toHaveBeenNthCalledWith(1, 1, 0);
    expect(nudge).toHaveBeenNthCalledWith(2, 0, -10);
  });

  it('resizes with Alt+arrows, clamps to the minimum size, and skips locked elements', async () => {
    const commit = vi.fn();
    render(<Harness spies={{ commit }} />);
    const [first, , locked] = screen.getAllByRole('option');
    fireEvent.keyDown(first, { key: 'Enter' });
    fireEvent.keyDown(first, { key: 'ArrowRight', altKey: true, shiftKey: true });
    await waitFor(() => expect(commit).toHaveBeenCalledWith([{ id: 'a', width: 210, height: 80 }]));
    fireEvent.keyDown(first, { key: 'ArrowUp', altKey: true, shiftKey: true });
    await waitFor(() => expect(commit).toHaveBeenLastCalledWith([{ id: 'a', width: 200, height: 70 }]));
    commit.mockClear();
    fireEvent.keyDown(locked, { key: 'Enter' });
    fireEvent.keyDown(locked, { key: 'ArrowRight', altKey: true });
    await Promise.resolve();
    expect(commit).not.toHaveBeenCalled();
  });

  it('deletes the selection and announces how to undo', async () => {
    const del = vi.fn();
    render(<Harness spies={{ del }} />);
    const option = screen.getAllByRole('option')[1];
    fireEvent.keyDown(option, { key: 'Delete' });
    expect(del).not.toHaveBeenCalled();
    fireEvent.keyDown(option, { key: 'Delete' });
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Deleted Shape element.*Z to undo/));
  });

  it('Escape clears the selection; Space toggles into a multi-selection', async () => {
    const clear = vi.fn();
    render(<Harness spies={{ clear }} />);
    const options = screen.getAllByRole('option');
    fireEvent.keyDown(options[0], { key: ' ' });
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(options[1], { key: ' ', shiftKey: true });
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 elements selected'));
    fireEvent.keyDown(options[1], { key: 'Escape' });
    expect(clear).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Selection cleared'));
  });

  it('consumes handled keys so the app-wide dispatcher does not repeat them', () => {
    render(<Harness />);
    const option = screen.getAllByRole('option')[0];
    expect(fireEvent.keyDown(option, { key: 'ArrowLeft' })).toBe(false);
    expect(fireEvent.keyDown(option, { key: 'z' })).toBe(true);
  });
});
