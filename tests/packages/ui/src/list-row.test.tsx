import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ContextMenu, Label, ListRow, useContextMenuTrigger } from '@lumacast/ui';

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

  it('Content strengthens its Label parts only while the row is selected', () => {
    const { container, rerender } = render(<ListRow as="button" selected><ListRow.Content><Label.xs tone="primary">One</Label.xs></ListRow.Content></ListRow>);
    const strong = 'group-data-[selected]/row:[&_[class*=label-]]:font-semibold';
    expect(screen.getByText('One').parentElement?.className).toContain(strong);
    expect((container.firstElementChild as HTMLElement).hasAttribute('data-selected')).toBe(true);
    rerender(<ListRow as="button"><ListRow.Content><Label.xs tone="primary">One</Label.xs></ListRow.Content></ListRow>);
    expect((container.firstElementChild as HTMLElement).hasAttribute('data-selected')).toBe(false);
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

  describe('surfaceProps', () => {
    const label = <ListRow.Content><Label.xs tone="primary">Row</Label.xs></ListRow.Content>;

    it('puts role, aria, data and handlers on the single focusable surface', () => {
      const onContextMenu = vi.fn();
      const { container } = render(
        <ListRow
          onClick={() => {}}
          surfaceProps={{ role: 'treeitem', 'aria-level': 2, 'data-x': '1', draggable: true, onContextMenu }}
        >
          {label}
          <ListRow.Actions><button>Act</button></ListRow.Actions>
        </ListRow>,
      );
      const surface = screen.getByRole('treeitem');
      expect(surface.getAttribute('aria-level')).toBe('2');
      expect(surface.getAttribute('data-x')).toBe('1');
      expect(surface.getAttribute('draggable')).toBe('true');
      fireEvent.contextMenu(surface);
      expect(onContextMenu).toHaveBeenCalledTimes(1);
      expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    });

    it('ignores undefined values so a hook cannot clear the row tab stop', () => {
      render(<ListRow onClick={() => {}} surfaceProps={{ tabIndex: undefined }}>{label}</ListRow>);
      expect(screen.getByRole('button', { name: 'Row' }).tabIndex).toBe(0);
    });

    it('merges className and lets aria-current be replaced', () => {
      render(<ListRow selected onClick={() => {}} surfaceProps={{ className: 'cursor-grab', 'aria-current': undefined, 'aria-selected': true }}>{label}</ListRow>);
      const surface = screen.getByRole('button', { name: 'Row' });
      expect(surface.className).toContain('cursor-grab');
      expect(surface.className).toContain('flex');
      expect(surface.hasAttribute('aria-current')).toBe(false);
      expect(surface.getAttribute('aria-selected')).toBe('true');
    });

    it('runs surfaceProps.onKeyDown before Enter/Space and lets it suppress activation', () => {
      const onClick = vi.fn();
      render(<ListRow onClick={onClick} surfaceProps={{ onKeyDown: (event) => { if (event.key === ' ') event.preventDefault(); } }}>{label}</ListRow>);
      const surface = screen.getByRole('button', { name: 'Row' });
      fireEvent.keyDown(surface, { key: ' ' });
      expect(onClick).not.toHaveBeenCalled();
      fireEvent.keyDown(surface, { key: 'Enter' });
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('keys pressed on an Actions button never reach the surface handler', () => {
      const onKeyDown = vi.fn();
      render(<ListRow onClick={() => {}} surfaceProps={{ onKeyDown }}>{label}<ListRow.Actions><button>Lock</button></ListRow.Actions></ListRow>);
      fireEvent.keyDown(screen.getByRole('button', { name: 'Lock' }), { key: ' ' });
      expect(onKeyDown).not.toHaveBeenCalled();
    });

    function HookRow({ onDelete }: { onDelete: () => void }) {
      const { ref, ...handlers } = useContextMenuTrigger({ onDelete });
      return <ListRow onClick={() => {}} surfaceRef={ref} surfaceProps={handlers}>{label}</ListRow>;
    }

    it('Delete fires from the focused ListRow surface bound to useContextMenuTrigger', () => {
      const onDelete = vi.fn();
      const { container } = render(<ContextMenu.Root><HookRow onDelete={onDelete} /></ContextMenu.Root>);
      expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
      const surface = screen.getByRole('button', { name: 'Row' });
      surface.focus();
      fireEvent.keyDown(surface, { key: 'Delete' });
      expect(onDelete).toHaveBeenCalledTimes(1);
    });
  });
});
