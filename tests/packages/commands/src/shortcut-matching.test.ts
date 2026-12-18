import { describe, expect, it } from 'vitest';
import { matchesShortcut } from '../../../../packages/commands/src/shortcut-matching';
import { SHORTCUTS } from '../../../../packages/commands/src/shortcuts';
import type { ShortcutDefinition } from '../../../../packages/commands/src/shortcuts';

function def(id: string): ShortcutDefinition {
  const d = SHORTCUTS.find((s) => s.id === id);
  if (!d) throw new Error(`Unknown shortcut id: ${id}`);
  return d;
}

function press(key: string, opts: Partial<Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>> = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    metaKey: opts.metaKey ?? false,
    ctrlKey: opts.ctrlKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    altKey: opts.altKey ?? false,
  });
}

/** Stands for "matched, returning something other than false" (the digit-range shortcuts return the digit itself). */
const MATCHED = Symbol('matched');

type ShortcutCase = [name: string, event: KeyboardEvent, shortcutId: string, expected: string | boolean | typeof MATCHED];

function expectMatch(event: KeyboardEvent, id: string, expected: string | boolean | typeof MATCHED): void {
  if (expected === MATCHED) expect(matchesShortcut(event, def(id))).not.toBe(false);
  else expect(matchesShortcut(event, def(id))).toBe(expected);
}

describe('matchesShortcut', () => {
  describe('exact matching — strict superset of declared modifiers must NOT match', () => {
    it.each<ShortcutCase>([
      ['Cmd+1 does not match activateSlide (no modifiers allowed)', press('1', { metaKey: true }), 'activateSlide', false],
      ['Shift+1 does not match activateSlide', press('1', { shiftKey: true }), 'activateSlide', false],
      ['Cmd+Enter does not match takeSlide (no modifiers allowed)', press('Enter', { metaKey: true }), 'takeSlide', false],
      ['Shift+Enter does not match takeSlide', press('Enter', { shiftKey: true }), 'takeSlide', false],
      ['Cmd+Backspace does not match deleteSelected (no modifiers allowed)', press('Backspace', { metaKey: true }), 'deleteSelected', false],
      ['Cmd+Alt+1 does not match setSlideBrowserMode (requires Alt only, not Cmd)', press('1', { metaKey: true, altKey: true }), 'setSlideBrowserMode', false],
      ['Cmd+Shift+C does not match copySelection (no Shift allowed)', press('c', { metaKey: true, shiftKey: true }), 'copySelection', false],
      ['Cmd+Alt+C does not match copySelection (no Alt allowed)', press('c', { metaKey: true, altKey: true }), 'copySelection', false],
    ])('%s', (_name, event, id, expected) => {
      expectMatch(event, id, expected);
    });
  });

  describe("'any' modifier is truly don't-care", () => {
    it.each<ShortcutCase>([
      ['nudgeOrGoNext matches ArrowRight without Shift', press('ArrowRight'), 'nudgeOrGoNext', MATCHED],
      ['nudgeOrGoNext matches ArrowRight with Shift', press('ArrowRight', { shiftKey: true }), 'nudgeOrGoNext', MATCHED],
      ['nudgeUp matches ArrowUp without Shift', press('ArrowUp'), 'nudgeUp', MATCHED],
      ['nudgeUp matches ArrowUp with Shift', press('ArrowUp', { shiftKey: true }), 'nudgeUp', MATCHED],
      ['nudgeDown matches ArrowDown without Shift', press('ArrowDown'), 'nudgeDown', MATCHED],
      ['nudgeDown matches ArrowDown with Shift', press('ArrowDown', { shiftKey: true }), 'nudgeDown', MATCHED],
    ])('%s', (_name, event, id, expected) => {
      expectMatch(event, id, expected);
    });
  });

  describe('meta is the Cmd/Ctrl union', () => {
    it.each<ShortcutCase>([
      ['metaKey alone satisfies meta:true', press('z', { metaKey: true }), 'undo', MATCHED],
      ['ctrlKey alone satisfies meta:true', press('z', { ctrlKey: true }), 'undo', MATCHED],
      ['neither metaKey nor ctrlKey fails meta:true', press('z'), 'undo', false],
    ])('%s', (_name, event, id, expected) => {
      expectMatch(event, id, expected);
    });
  });

  describe('digit-range patterns', () => {
    it.each<ShortcutCase>([
      ['in-range digit matches and returns the digit string', press('3'), 'activateSlide', '3'],
      ['lower bound matches', press('1'), 'activateSlide', '1'],
      ['upper bound matches', press('9'), 'activateSlide', '9'],
      ['out-of-range digit does not match', press('0'), 'activateSlide', false],
      ['non-digit key does not match', press('a'), 'activateSlide', false],
      ['setSlideBrowserMode matches digit 1-2', press('2', { altKey: true }), 'setSlideBrowserMode', '2'],
      ['setSlideBrowserMode rejects digit 3', press('3'), 'setSlideBrowserMode', false],
    ])('%s', (_name, event, id, expected) => {
      expectMatch(event, id, expected);
    });
  });

  describe('alternation patterns', () => {
    it.each<ShortcutCase>([
      ['Enter matches takeSlide', press('Enter'), 'takeSlide', true],
      ['Space matches takeSlide', press(' '), 'takeSlide', true],
      ['Delete matches deleteSelected', press('Delete'), 'deleteSelected', true],
      ['Backspace matches deleteSelected', press('Backspace'), 'deleteSelected', true],
    ])('%s', (_name, event, id, expected) => {
      expectMatch(event, id, expected);
    });
    it('Space literal means the spacebar key', () => {
      expect(matchesShortcut(press('Space'), def('takeSlide'))).toBe(false);
      expect(matchesShortcut(press(' '), def('takeSlide'))).toBe(true);
    });

    it('letter key matching is case-insensitive', () => {
      expect(matchesShortcut(press('C', { metaKey: true }), def('copySelection'))).not.toBe(false);
      expect(matchesShortcut(press('c', { metaKey: true }), def('copySelection'))).not.toBe(false);
    });
  });
});
