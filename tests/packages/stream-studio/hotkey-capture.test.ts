import { describe, expect, it } from 'vitest';
import { classifyHotkeyCapture, type HotkeyCaptureKeyEvent } from '../../../packages/stream-model/src';

const base: HotkeyCaptureKeyEvent = { key: 'F9', repeat: false, ctrlKey: true, altKey: true, shiftKey: false, metaKey: false };

describe('hotkey capture', () => {
  it('uses the same validation as persisted bindings', () => {
    expect(classifyHotkeyCapture(base)).toEqual({ kind: 'accelerator', value: 'Control+Alt+F9' });
    expect(classifyHotkeyCapture({ ...base, key: 's', altKey: false })).toMatchObject({ kind: 'invalid', error: expect.stringMatching(/reserved/) });
    expect(classifyHotkeyCapture({ ...base, key: 'F9', ctrlKey: false, altKey: false, shiftKey: true })).toMatchObject({ kind: 'invalid' });
  });

  it('keeps cancel, clear, and bare modifier semantics', () => {
    const plain = { ...base, ctrlKey: false, altKey: false };
    expect(classifyHotkeyCapture({ ...plain, key: 'Escape' })).toEqual({ kind: 'cancel' });
    expect(classifyHotkeyCapture({ ...plain, key: 'Backspace' })).toEqual({ kind: 'clear' });
    expect(classifyHotkeyCapture({ ...base, key: 'Escape' })).toMatchObject({ kind: 'invalid' });
    expect(classifyHotkeyCapture({ ...base, key: 'Delete' })).toMatchObject({ kind: 'invalid' });
    expect(classifyHotkeyCapture({ ...base, key: 'Shift' })).toEqual({ kind: 'ignore' });
  });

  it('leaves AltGraph and composition for text entry', () => {
    expect(classifyHotkeyCapture({ ...base, key: 'e', getModifierState: (key) => key === 'AltGraph' })).toMatchObject({ kind: 'invalid' });
    expect(classifyHotkeyCapture({ ...base, key: 'Dead' })).toMatchObject({ kind: 'invalid' });
  });

  it.each([
    ['≥', 'Period', false, 'Alt+Super+.'],
    ['>', 'Period', true, 'Alt+Shift+Super+.'],
    ['»', 'BracketRight', false, 'Alt+Super+]'],
    ['å', 'KeyA', false, 'Alt+Super+A'],
  ] as const)('uses the underlying key for Option-generated %s', (key, code, shiftKey, value) => {
    const event = { ...base, ctrlKey: false, metaKey: true, key, code, shiftKey };
    expect(classifyHotkeyCapture(event, 'darwin')).toEqual({ kind: 'accelerator', value });
  });

  it('gives usable guidance for an unsupported symbol and leaves other platforms alone', () => {
    const event = { ...base, ctrlKey: false, metaKey: true, key: '≥' };
    expect(classifyHotkeyCapture(event, 'darwin')).toMatchObject({ kind: 'invalid', error: expect.stringMatching(/Cmd\+Option\+≥.*letter.*number.*function key/) });
    expect(classifyHotkeyCapture({ ...event, code: 'Period' }, 'linux')).toMatchObject({ kind: 'invalid' });
    expect(classifyHotkeyCapture({ ...event, code: 'Period', getModifierState: () => true }, 'darwin')).toMatchObject({ kind: 'invalid' });
  });
});
