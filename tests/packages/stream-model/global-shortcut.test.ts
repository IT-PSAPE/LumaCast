import { describe, expect, it } from 'vitest';
import { DEFAULT_STREAM_GLOBAL_HOTKEYS, normalizeGlobalShortcut } from '../../../packages/stream-model/src';

describe('normalizeGlobalShortcut', () => {
  it('keeps default bindings and normalizes modifier and key aliases', () => {
    for (const shortcut of Object.values(DEFAULT_STREAM_GLOBAL_HOTKEYS)) expect(normalizeGlobalShortcut(shortcut)).toBe(shortcut);
    expect(normalizeGlobalShortcut('ctrl+option+f9')).toBe('Control+Alt+F9');
    expect(normalizeGlobalShortcut('cmd+shift+f8')).toBe('Shift+Super+F8');
    expect(normalizeGlobalShortcut('alt+control+f9')).toBe('Control+Alt+F9');
    expect(normalizeGlobalShortcut('')).toBe('');
    expect(normalizeGlobalShortcut('Cmd+Option+>')).toBe(normalizeGlobalShortcut('Cmd+Option+Shift+.'));
    expect(normalizeGlobalShortcut('Cmd+Option+<')).toBe(normalizeGlobalShortcut('Cmd+Option+Shift+,'));
  });

  it.each(['Super+T', 'Win+V', 'Meta+Shift+F9', 'Control+Alt+F12'])('rejects Windows-reserved %s before registration', value => {
    expect(() => normalizeGlobalShortcut(value, 'win32')).toThrow(/reserved by Windows/);
  });

  it.each([
    ['Shift+F9', /Shift alone/],
    ['AltGraph+F9', /AltGraph/],
    ['Control+AltGraph+E', /AltGraph/],
    ['Control+Super+F9', /cannot be combined/],
    ['Control+S', /reserved/],
    ['Super+Shift+R', /reserved/],
    ['Control+Shift+Backspace', /reserved/],
    ['Alt+1', /reserved|menu/i],
    ['Alt+Tab', /reserved/],
    ['Alt+F4', /reserved/],
    ['Control+Alt+Delete', /reserved/],
    ['Control+Alt+Left', /reserved/],
    ['Alt+Left', /reserved/],
    ['Super+Right', /reserved/],
    ['Control+Plus', /reserved/],
    ['Control+Shift+I', /reserved/],
    ['Super+Space', /reserved/],
    ['Control+Control+F9', /repeat/],
    ['Control+F9+F10', /one non-modifier/],
    ['Control+constructor', /supported/],
    ['toString+F9', /supported/],
    ['Super+Shift+Q', /reserved/],
    ['Super+Shift+M', /reserved/],
  ])('rejects %s', (shortcut, reason) => {
    expect(() => normalizeGlobalShortcut(shortcut)).toThrow(reason);
  });
});
