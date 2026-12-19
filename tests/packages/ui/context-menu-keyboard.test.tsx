// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { ContextMenu, useContextMenuTrigger } from '../../../packages/ui/src/context-menu';

function Trigger({ onDelete, children, disabled }: { onDelete: () => void; children?: ReactNode; disabled?: boolean }) {
  const { ref, ...handlers } = useContextMenuTrigger({ onDelete, disabled });
  return <div {...handlers} ref={ref} role="button">Row{children}</div>;
}

afterEach(cleanup);

it('keeps disabled delete triggers out of the tab order', () => {
  const onDelete = vi.fn();
  const view = render(<ContextMenu.Root><Trigger onDelete={onDelete} disabled /></ContextMenu.Root>);
  const row = view.getByRole('button');
  expect(row.tabIndex).toBe(-1);
  expect(row.hasAttribute('data-context-menu-delete-trigger')).toBe(false);
  fireEvent.keyDown(row, { key: 'Delete' });
  expect(onDelete).not.toHaveBeenCalled();
});

it('only deletes for unmodified Delete or Backspace on the trigger itself', () => {
  const onDelete = vi.fn();
  const view = render(<ContextMenu.Root><Trigger onDelete={onDelete} /></ContextMenu.Root>);
  const row = view.getByRole('button', { name: 'Row' });
  for (const options of [
    { key: 'Backspace', ctrlKey: true, shiftKey: true },
    { key: 'Backspace', metaKey: true, shiftKey: true },
    { key: 'Delete', shiftKey: true },
    { key: 'Backspace', ctrlKey: true },
    { key: 'Delete', altKey: true },
  ]) {
    const event = new KeyboardEvent('keydown', { ...options, bubbles: true, cancelable: true });
    fireEvent(row, event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(onDelete).not.toHaveBeenCalled();
  fireEvent.keyDown(row, { key: 'Delete' });
  fireEvent.keyDown(row, { key: 'Backspace' });
  fireEvent.keyDown(row, { key: 'Backspace', repeat: true });
  expect(onDelete).toHaveBeenCalledTimes(2);
});

it('opens a keyboard menu only for the exact shortcut on the trigger', () => {
  const view = render(<ContextMenu.Root><Trigger onDelete={vi.fn()}><input aria-label="Child" /></Trigger></ContextMenu.Root>);
  const row = view.getByRole('button');
  for (const [target, keys] of [
    [row, { key: 'F10', shiftKey: true, ctrlKey: true }],
    [row, { key: 'ContextMenu', altKey: true }],
    [view.getByRole('textbox'), { key: 'F10', shiftKey: true }],
  ] as const) {
    expect(fireEvent.keyDown(target, keys)).toBe(true);
  }
  expect(view.queryByRole('menu')).toBeNull();
  expect(fireEvent.keyDown(row, { key: 'F10', shiftKey: true })).toBe(false);
});

it('does not delete the wrapper for a child input or nested tile', () => {
  const onDelete = vi.fn();
  const view = render(
    <ContextMenu.Root>
      <Trigger onDelete={onDelete}>
        <input aria-label="Rename" />
        <div role="button" tabIndex={0}>Tile</div>
      </Trigger>
    </ContextMenu.Root>,
  );
  for (const child of [view.getByRole('textbox'), view.getByRole('button', { name: 'Tile' })]) {
    child.focus();
    const event = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    fireEvent(child, event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(onDelete).not.toHaveBeenCalled();
});
