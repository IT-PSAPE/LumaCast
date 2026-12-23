// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { KeyboardShortcutsPanel } from '@renderer/screens/settings/keyboard-shortcuts-panel';
import { filterShortcutGroups, shortcutReference } from '@renderer/screens/settings/keyboard-shortcut-reference';

const gateway = vi.hoisted(() => ({ platform: 'darwin' }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: gateway }));

afterEach(() => { cleanup(); gateway.platform = 'darwin'; });

it('shows the system-wide settings slot before the scoped in-app reference', () => {
  render(<KeyboardShortcutsPanel><section aria-label="System-wide hotkeys">Configured keys</section></KeyboardShortcutsPanel>);
  const title = screen.getByRole('heading', { name: 'Keyboard shortcuts' });
  const system = screen.getByRole('region', { name: 'System-wide hotkeys' });
  const reference = screen.getByRole('region', { name: 'In-app shortcuts' });
  expect(title.compareDocumentPosition(system) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(system.compareDocumentPosition(reference) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Show playback' })).getAllByText('Live').length).toBeGreaterThan(0);
  expect(screen.getByRole('region', { name: 'Stream source canvas' })).toBeTruthy();
});

it('filters labels, scope and key sequences and restores the full reference', () => {
  render(<KeyboardShortcutsPanel />);
  const search = screen.getByRole('searchbox', { name: 'Filter shortcuts' });
  fireEvent.change(search, { target: { value: 'stream transition' } });
  expect(screen.getByText('Transition focused Preview to Program')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Files' })).toBeNull();
  fireEvent.change(search, { target: { value: 'not a shortcut' } });
  expect(screen.getByRole('status').textContent).toBe('No matching shortcuts.');
  fireEvent.change(search, { target: { value: '' } });
  expect(screen.getByRole('region', { name: 'Files' })).toBeTruthy();
});

it('uses platform modifiers consistently across shared and scoped shortcuts', () => {
  const mac = shortcutReference(true);
  const windows = shortcutReference(false);
  const row = (groups: ReturnType<typeof shortcutReference>, title: string, label: string) =>
    groups.find((group) => group.title === title)?.rows.find((entry) => entry.label === label);
  expect(row(mac, 'Files', 'New Presentation')?.keys).toBe('Cmd+N');
  expect(row(windows, 'Files', 'New Presentation')?.keys).toBe('Ctrl+N');
  expect(row(mac, 'Stream scenes and sources', 'Copy sources')?.keys).toBe('Cmd+C');
  expect(row(mac, 'Stream scenes and sources', 'Paste sources')?.keys).toBe('Cmd+V');
  expect(row(windows, 'Stream source canvas', 'Resize selection')?.keys).toBe('Alt+Arrow keys');
  expect(filterShortcutGroups(windows, 'Ctrl+Shift+Backspace').map((group) => group.title)).toEqual(['Show playback']);
  expect(filterShortcutGroups(windows, 'Control+Shift+Backspace').map((group) => group.title)).toEqual(['Show playback']);
  expect(filterShortcutGroups(mac, 'Command+Shift+Backspace').map((group) => group.title)).toEqual(['Show playback']);

  for (const canvas of ['Canvas objects', 'Stream source canvas']) {
    expect(row(mac, canvas, 'Crop image or video')?.keys).toBe('Cmd+Drag handle');
    expect(row(windows, canvas, 'Drag a copy')?.keys).toBe('Ctrl+Drag');
    expect(row(windows, canvas, 'Ignore snapping')?.keys).toBe('Alt+Drag');
  }

  gateway.platform = 'win32';
  render(<KeyboardShortcutsPanel />);
  const files = within(screen.getByRole('region', { name: 'Files' }));
  expect(files.getAllByText('Ctrl').length).toBeGreaterThan(0);
  expect(files.queryByText('Cmd')).toBeNull();
});
