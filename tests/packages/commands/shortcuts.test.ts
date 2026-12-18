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
