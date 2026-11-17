import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Label, ListRow } from '@lumacast/ui';

afterEach(cleanup);

describe('ListRow', () => {
  it('Content composes truncating Typography labels', () => {
    render(<ListRow as="button"><ListRow.Content><Label.xs tone="primary">A very long name</Label.xs></ListRow.Content></ListRow>);
    const label = screen.getByText('A very long name');
    expect(label.className).toContain('min-w-0');
    expect(label.className).toContain('truncate');
  });

  it('selected: aria-current, selected surface and strong label', () => {
    const { container } = render(
      <ListRow as="button" selected>
        <ListRow.Content><Label.xs tone="primary" weight="strong">One</Label.xs></ListRow.Content>
      </ListRow>,
    );
    expect(screen.getByRole('button', { name: 'One' }).getAttribute('aria-current')).toBe('true');
    const row = container.firstElementChild as HTMLElement;
    expect(row.hasAttribute('data-selected')).toBe(true);
    expect(row.className).toContain('bg-surface-selected');
    expect(row.className).not.toContain('border-primary');
    expect(screen.getByText('One').className).toContain('font-semibold');
  });

  it('unselected has no aria-current', () => {
    render(<ListRow as="button"><ListRow.Content><Label.xs tone="primary">One</Label.xs></ListRow.Content></ListRow>);
    expect(screen.getByRole('button', { name: 'One' }).hasAttribute('aria-current')).toBe(false);
  });

  it('renders the requested element', () => {
    const content = <ListRow.Content><Label.xs tone="primary">X</Label.xs></ListRow.Content>;
    const { rerender } = render(<ListRow as="button" onClick={() => {}}>{content}</ListRow>);
    expect(screen.getByRole('button', { name: 'X' }).tagName).toBe('BUTTON');
    rerender(<ListRow as="a" href="/x">{content}</ListRow>);
    expect(screen.getByRole('link', { name: 'X' }).tagName).toBe('A');
    rerender(<ListRow as="div" onClick={() => {}}>{content}</ListRow>);
    expect(screen.getByRole('button', { name: 'X' }).tagName).toBe('DIV');
    rerender(<ListRow>{content}</ListRow>);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('disabled button does not fire onClick', () => {
    const onClick = vi.fn();
    render(<ListRow as="button" disabled onClick={onClick}><ListRow.Content><Label.xs tone="primary">X</Label.xs></ListRow.Content></ListRow>);
    fireEvent.click(screen.getByRole('button', { name: 'X' }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('Actions are outside the row surface, tabbable, and do not trigger the row', () => {
    const onRow = vi.fn();
    const onAction = vi.fn();
    render(
      <ListRow as="button" onClick={onRow}>
        <ListRow.Content><Label.xs tone="primary">Scene</Label.xs></ListRow.Content>
        <ListRow.Actions><button type="button" aria-label="Delete" onClick={onAction} /></ListRow.Actions>
      </ListRow>,
    );
    const row = screen.getByRole('button', { name: 'Scene' });
    const del = screen.getByRole('button', { name: 'Delete' });
    expect(row.contains(del)).toBe(false);
    expect(del.closest('button:not([aria-label="Delete"]), a, [role="button"]')).toBeNull();
    for (const el of [row, del]) {
      expect(el.tabIndex).toBe(0);
      el.focus();
      expect(document.activeElement).toBe(el);
    }
    fireEvent.click(del);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onRow).not.toHaveBeenCalled();
  });

  it('div surface activates with Enter and Space', () => {
    const onClick = vi.fn();
    render(<ListRow onClick={onClick}><ListRow.Content><Label.xs tone="primary">Row</Label.xs></ListRow.Content></ListRow>);
    const row = screen.getByRole('button', { name: 'Row' });
    expect(row.tabIndex).toBe(0);
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.keyDown(row, { key: ' ' });
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('actions hide until hover/focus by default but stay in the DOM and tab order', () => {
    render(
      <ListRow onClick={() => {}}>
        <ListRow.Content><Label.xs tone="primary">Row</Label.xs></ListRow.Content>
        <ListRow.Actions><button>Revoke</button></ListRow.Actions>
      </ListRow>,
    );
    const wrap = screen.getByRole('button', { name: 'Revoke' }).parentElement!;
    expect(wrap.className).toContain('opacity-0');
    expect(wrap.className).toContain('group-focus-within/row:opacity-100');
    expect(screen.getByRole('button', { name: 'Revoke' }).tabIndex).toBe(0);
  });

  it('actions="always" are never faded', () => {
    render(<ListRow actions="always"><ListRow.Content><Label.xs tone="primary">Row</Label.xs></ListRow.Content><ListRow.Actions><button>Update</button></ListRow.Actions></ListRow>);
    const wrap = screen.getByRole('button', { name: 'Update' }).parentElement!;
    expect(wrap.className).not.toContain('opacity-0');
  });

  it('Content composes an optional secondary line', () => {
    const { container, rerender } = render(<ListRow><ListRow.Content><Label.sm tone="primary">Name</Label.sm></ListRow.Content></ListRow>);
    expect(container.querySelector('[data-list-row-description]')).toBeNull();
    rerender(<ListRow><ListRow.Content><Label.sm tone="primary">Name</Label.sm><Label.xs tone="muted" className="w-full">v1.2 installed</Label.xs></ListRow.Content></ListRow>);
    expect(screen.getByText('v1.2 installed').className).toContain('truncate');
    expect(screen.getByText('Name').className).toContain('truncate');
  });
});
