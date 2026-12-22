import { expect, it } from 'vitest';
import { createMenuCommandClaimRegistry, matchesShortcut, menuCommandForEvent, SHORTCUTS } from '@lumacast/commands';

function keyEvent(key: string, modifiers: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return { key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...modifiers } as KeyboardEvent;
}

it('routes redo separately from undo and consumes the matching native menu claim once', () => {
  const event = keyEvent('Z', { ctrlKey: true, shiftKey: true });
  const undo = SHORTCUTS.find((shortcut) => shortcut.id === 'undo')!;
  const redo = SHORTCUTS.find((shortcut) => shortcut.id === 'redo')!;
  expect(matchesShortcut(event, undo)).toBe(false);
  expect(matchesShortcut(event, redo)).toBe(true);
  const claims = createMenuCommandClaimRegistry({ now: () => 0 });
  claims.claimForShortcut('redo');
  const command = menuCommandForEvent(event)!;
  expect(command).toBe('edit.redo');
  expect(claims.consume(command)).toBe(true);
  expect(claims.consume(command)).toBe(false);
});

it('requires the exact platform modifier and rejects composition and AltGr', () => {
  const switchPage = SHORTCUTS.find((shortcut) => shortcut.id === 'switchWorkbenchMode')!;
  expect(matchesShortcut(keyEvent('2', { ctrlKey: true }), switchPage, 'other')).toBe('2');
  expect(matchesShortcut(keyEvent('2', { metaKey: true }), switchPage, 'darwin')).toBe('2');
  expect(matchesShortcut(keyEvent('2', { ctrlKey: true, metaKey: true }), switchPage, 'other')).toBe(false);
  expect(matchesShortcut(keyEvent('2', { ctrlKey: true, metaKey: true }), switchPage, 'darwin')).toBe(false);
  expect(matchesShortcut(keyEvent('2', { ctrlKey: true, altKey: true }), switchPage, 'other')).toBe(false);
  expect(matchesShortcut(keyEvent('Dead', { ctrlKey: true }), switchPage, 'other')).toBe(false);
  expect(matchesShortcut(keyEvent('2', { ctrlKey: true, getModifierState: () => true }), switchPage, 'other')).toBe(false);
});

it.each(['darwin', 'other'] as const)('matches only the platform Mod for native menu and File shortcuts on %s', platform => {
  const mod = platform === 'darwin' ? { metaKey: true } : { ctrlKey: true };
  const other = platform === 'darwin' ? { ctrlKey: true } : { metaKey: true };
  expect(menuCommandForEvent(keyEvent('o', mod), platform)).toBe('file.reviewFile');
  expect(menuCommandForEvent(keyEvent('n', mod), platform, 'show')).toBe('file.newPresentation');
  expect(menuCommandForEvent(keyEvent('n', mod), platform, 'stream')).toBe('file.newScene');
  expect(menuCommandForEvent(keyEvent('P', { ...mod, shiftKey: true }), platform, 'stream')).toBe('file.newPlaylist');
  expect(menuCommandForEvent(keyEvent('/', mod), platform)).toBe('app.openShortcuts');
  expect(menuCommandForEvent(keyEvent(',', mod), platform)).toBe('app.openSettings');
  expect(menuCommandForEvent(keyEvent('4', mod), platform)).toBe('view.mode.themeEditor');
  for (const modifiers of [other, { metaKey: true, ctrlKey: true }, { ...mod, altKey: true }, { ...mod, isComposing: true }]) {
    expect(menuCommandForEvent(keyEvent('o', modifiers), platform)).toBeNull();
    expect(menuCommandForEvent(keyEvent('z', modifiers), platform)).toBeNull();
  }
  for (const key of ['Enter', 'Escape', 'Delete', 'Backspace', 'ArrowLeft', 'ArrowRight']) {
    expect(menuCommandForEvent(keyEvent(key), platform)).toBeNull();
  }
});

it('opens the assistant with Mod+J only, and no other shortcut answers to it', () => {
  const answering = (event: KeyboardEvent, platform: 'darwin' | 'other') =>
    SHORTCUTS.filter((shortcut) => matchesShortcut(event, shortcut, platform) !== false).map((shortcut) => shortcut.id);
  expect(answering(keyEvent('j', { metaKey: true }), 'darwin')).toEqual(['toggleAssistant']);
  expect(answering(keyEvent('j', { ctrlKey: true }), 'other')).toEqual(['toggleAssistant']);
  expect(answering(keyEvent('j', { ctrlKey: true }), 'darwin')).toEqual([]);
  expect(answering(keyEvent('J', { ctrlKey: true, shiftKey: true }), 'other')).toEqual([]);
  // The native menu has no command on the same key.
  expect(menuCommandForEvent(keyEvent('j', { ctrlKey: true }), 'other')).toBeNull();
});
