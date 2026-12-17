import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PLAYLIST_ICONS } from '../../../../../../apps/cast/renderer/components/display/playlist-icon';
import { PlaylistIconPicker } from '../../../../../../apps/cast/renderer/components/overlays/playlist-icon-picker';

afterEach(cleanup);

function setup(props: Partial<React.ComponentProps<typeof PlaylistIconPicker>> = {}) {
  const onSelect = vi.fn();
  const onOpenChange = vi.fn();
  const anchor = document.createElement('span');
  document.body.append(anchor);
  render(<PlaylistIconPicker open anchor={anchor} icon={null} onSelect={onSelect} onOpenChange={onOpenChange} {...props} />);
  return { onSelect, onOpenChange };
}

describe('PlaylistIconPicker', () => {
  it('shows every icon as a button named by its label, with no heading', () => {
    setup();

    const grid = screen.getByRole('toolbar', { name: 'Playlist icon' });
    expect(grid.querySelectorAll('button')).toHaveLength(PLAYLIST_ICONS.length);
    for (const { label } of PLAYLIST_ICONS) expect(screen.getByRole('button', { name: label })).toBeTruthy();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('lays the icons out in eight columns', () => {
    setup();

    expect(screen.getByRole('toolbar', { name: 'Playlist icon' }).style.gridTemplateColumns).toBe('repeat(8, max-content)');
  });

  it('marks the current icon pressed, treating no icon as the default list icon', () => {
    setup({ icon: 'star' });
    expect(screen.getByRole('button', { name: 'Star' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('false');
    cleanup();

    setup({ icon: null });
    expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('saves the chosen icon name and closes', () => {
    const { onSelect, onOpenChange } = setup();

    fireEvent.click(screen.getByRole('button', { name: 'Praying hands' }));

    expect(onSelect).toHaveBeenCalledWith('hands-praying');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('saves null for the default list icon', () => {
    const { onSelect } = setup({ icon: 'star' });

    fireEvent.click(screen.getByRole('button', { name: 'List' }));

    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it('moves focus through the grid with the arrow keys', () => {
    setup();
    const first = screen.getByRole('button', { name: 'List' });
    first.focus();

    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: PLAYLIST_ICONS[1]!.label }));

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: PLAYLIST_ICONS[9]!.label }));

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: PLAYLIST_ICONS[8]!.label }));

    // The first row has nothing above it.
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(first);
  });

  it('renders nothing while closed', () => {
    setup({ open: false });

    expect(screen.queryByRole('toolbar', { name: 'Playlist icon' })).toBeNull();
  });
});
