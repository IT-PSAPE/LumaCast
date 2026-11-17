import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DropdownMenu } from '@lumacast/ui';

async function settle() {
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
}

afterEach(cleanup);

async function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  await settle();
}

describe('DropdownMenu', () => {
  it('renders entries as a normal menu and keeps the trigger ARIA', async () => {
    render(<DropdownMenu trigger={<button type="button">Open</button>} entries={[{ id: 'a', label: 'Alpha' }]} />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await openMenu();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('data-popup-open')).toBe('');
    expect(trigger.hasAttribute('aria-pressed')).toBe(false);
    expect(screen.getByRole('menu', { name: 'Open' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Alpha' })).toBeTruthy();
  });

  it('uses an explicit popup label while preserving the trigger name', async () => {
    render(<DropdownMenu label="Source actions" trigger={<button type="button" aria-label="More source actions" />} entries={[{ id: 'a', label: 'Alpha' }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'More source actions' }));
    await settle();
    expect(screen.getByRole('menu', { name: 'Source actions' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More source actions' })).toBeTruthy();
  });

  it('renders MenuItem.icon', async () => {
    render(<DropdownMenu trigger={<button type="button">Open</button>} entries={[{ id: 'a', label: 'Alpha', icon: <svg data-testid="icon" /> }]} />);
    await openMenu();
    expect(screen.getByTestId('icon')).toBeTruthy();
  });

  it('renders children inside the same menu surface', async () => {
    render(<DropdownMenu trigger={<button type="button">Open</button>}><p>Preview row</p></DropdownMenu>);
    await openMenu();
    const content = screen.getByText('Preview row');
    expect(content.closest('[role="menu"]')).toBeTruthy();
  });

  it('render-prop close dismisses the menu', async () => {
    render(
      <DropdownMenu trigger={<button type="button">Open</button>}>
        {({ close }) => <button type="button" onClick={close}>Done</button>}
      </DropdownMenu>,
    );
    await openMenu();
    fireEvent.click(screen.getByText('Done'));
    await settle();
    expect(screen.queryByText('Done')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open' }).getAttribute('aria-expanded')).toBe('false');
  });
});

describe('DropdownMenu compound parts', () => {
  it('composes Item, Separator and Submenu', async () => {
    const onSelect = vi.fn();
    render(
      <DropdownMenu trigger={<button type="button">Open</button>}>
        <DropdownMenu.Item label="Rename" shortcut="F2" onSelect={onSelect} />
        <DropdownMenu.Separator />
        <DropdownMenu.Item label="Delete" danger />
        <DropdownMenu.Submenu label="Move to"><DropdownMenu.Item label="Inbox" /></DropdownMenu.Submenu>
      </DropdownMenu>,
    );
    await openMenu();
    expect(screen.getByRole('separator')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Move to/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    await settle();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Item supports checked state', async () => {
    render(
      <DropdownMenu trigger={<button type="button">Open</button>}>
        <DropdownMenu.Item label="Grid" checked />
      </DropdownMenu>,
    );
    await openMenu();
    expect(screen.getByRole('menuitemcheckbox', { name: 'Grid' }).getAttribute('aria-checked')).toBe('true');
  });

  it('Row hosts a labelled control whose arrow keys do not move menu focus; Escape still closes', async () => {
    render(
      <DropdownMenu trigger={<button type="button">Open</button>}>
        <DropdownMenu.Item label="Mute" />
        <DropdownMenu.Row label="Volume"><input type="range" aria-label="Level" defaultValue={50} /></DropdownMenu.Row>
        <DropdownMenu.Item label="Other" />
      </DropdownMenu>,
    );
    await openMenu();
    const group = screen.getByRole('group', { name: 'Volume' });
    const range = screen.getByRole('slider', { name: 'Level' });
    range.focus();
    fireEvent.keyDown(range, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(range);
    expect(group.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(range, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('matchTriggerWidth lifts the max width and binds min width to the anchor', async () => {
    render(<DropdownMenu matchTriggerWidth trigger={<button type="button">Open</button>} entries={[{ id: 'a', label: 'Alpha' }]} />);
    await openMenu();
    const menu = screen.getByRole('menu');
    expect(menu.className).toContain('min-w-(--anchor-width)');
    expect(menu.className).toContain('max-w-none');
  });
});
