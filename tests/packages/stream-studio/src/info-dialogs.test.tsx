import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AboutDialog, ShortcutsDialog, shortcutRows } from '../../../../packages/stream-studio/src/dialogs/info-dialogs';

afterEach(cleanup);

describe('info dialogs', () => {
  it('uses the platform modifier for crop and primary shortcuts', () => {
    expect(shortcutRows('darwin').find(([name]) => name === 'Crop Source')?.[1]).toBe('⌘ + resize handle');
    expect(shortcutRows('win32').find(([name]) => name === 'Crop Source')?.[1]).toBe('Ctrl + resize handle');
  });

  it('lists every shortcut in an accessible dialog and closes on Escape', () => {
    const onClose = vi.fn();
    render(<ShortcutsDialog platform="linux" onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    expect(dialog.querySelectorAll('dt')).toHaveLength(shortcutRows('linux').length);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the version only when known', () => {
    const { rerender } = render(<AboutDialog onClose={() => undefined} />);
    expect(screen.getByText('LumaStream')).toBeInTheDocument();
    rerender(<AboutDialog version="1.2.3" onClose={() => undefined} />);
    expect(screen.getByText('LumaStream 1.2.3')).toBeInTheDocument();
  });

  it('names the hosting app in the title and body', () => {
    render(<AboutDialog appName="LumaCast" version="1.2.3" onClose={() => undefined} />);
    expect(screen.getByRole('dialog', { name: 'About LumaCast' })).toBeInTheDocument();
    expect(screen.getByText('LumaCast 1.2.3')).toBeInTheDocument();
    expect(screen.queryByText(/LumaStream/)).not.toBeInTheDocument();
  });
});
