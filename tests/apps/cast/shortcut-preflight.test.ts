// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installShortcutPreflight } from '@renderer/application/shortcut-preflight';
import { focusShortcutPanel } from '@renderer/utils/keyboard-shortcut-target';

let dispose: () => void;
let button: HTMLButtonElement;
const clicked = vi.fn();
const space = { key: ' ', code: 'Space' };

function key(type: 'keydown' | 'keyup', options: KeyboardEventInit, target = document.activeElement!) {
  return target.dispatchEvent(new KeyboardEvent(type, { ...options, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  clicked.mockClear();
  document.body.innerHTML = '<div data-shortcut-panel="transport" tabindex="-1"><button data-shortcut-id="one">Play</button></div>';
  button = document.querySelector('button')!;
  button.focus();
  button.onclick = clicked;
  dispose = installShortcutPreflight();
});

afterEach(() => { dispose(); document.body.replaceChildren(); });

it('delivers one Space activation on release and respects control cancellation', () => {
  expect(key('keydown', space)).toBe(false);
  key('keydown', { ...space, repeat: true });
  expect(clicked).not.toHaveBeenCalled();
  key('keyup', space);
  expect(clicked).toHaveBeenCalledTimes(1);
  const selected = vi.fn((event: KeyboardEvent) => event.preventDefault());
  button.addEventListener('keydown', selected);
  key('keydown', { ...space, shiftKey: true });
  expect(selected).not.toHaveBeenCalled();
  key('keyup', { ...space, shiftKey: true });
  expect(selected).toHaveBeenCalledTimes(1);
  expect(clicked).toHaveBeenCalledTimes(1);
});

it.each(['modifier', 'key', 'pointer', 'blur', 'refocus', 'selection', 'source', 'dialog', 'disabled'])('cancels Space after a change in %s', kind => {
  key('keydown', space);
  if (kind === 'modifier') key('keydown', { key: 'Control', ctrlKey: true });
  if (kind === 'key') expect(key('keydown', { key: 'a' })).toBe(false);
  if (kind === 'pointer') button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  if (kind === 'blur') window.dispatchEvent(new Event('blur'));
  if (kind === 'refocus') { button.blur(); button.focus(); }
  if (kind === 'selection') button.parentElement!.dataset.shortcutSelection = 'two';
  if (kind === 'source') button.dataset.shortcutId = 'two';
  if (kind === 'dialog') document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>');
  if (kind === 'disabled') button.disabled = true;
  key('keyup', space);
  expect(clicked).not.toHaveBeenCalled();
});

it('blocks an overlapping shortcut and native activation on modified or held keys', () => {
  const handler = vi.fn();
  button.addEventListener('keydown', handler);
  key('keydown', { ...space, metaKey: true });
  key('keydown', { key: 'a', metaKey: true });
  key('keyup', { key: 'a', metaKey: true });
  key('keyup', space);
  expect(handler).not.toHaveBeenCalled();
  key('keydown', { ...space, shiftKey: true });
  key('keyup', { ...space, shiftKey: true });
  expect(clicked).not.toHaveBeenCalled();
  expect(key('keydown', { key: 'Enter', ctrlKey: true })).toBe(false);
  key('keyup', { key: 'Enter' });
  expect(key('keydown', { key: 'Enter', repeat: true })).toBe(false);
});

it('lets the Stream page have modified Enter while Preview is shown, except in a dialog', () => {
  const preview = document.body.appendChild(document.createElement('div'));
  preview.dataset.streamPreview = 'scene';
  const chord = { key: 'Enter', ctrlKey: true };
  expect(key('keydown', chord)).toBe(true);
  key('keyup', chord);
  expect(key('keydown', { ...chord, repeat: true })).toBe(false);
  key('keyup', chord);
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  dialog.append(button);
  button.focus();
  expect(key('keydown', chord)).toBe(false);
  key('keyup', chord);
  preview.remove();
  document.body.append(button);
  dialog.remove();
  button.focus();
  expect(key('keydown', chord)).toBe(false);
});

it('never reinterprets a held movement after pressing and releasing another modifier', () => {
  const right = { key: 'ArrowRight' };
  expect(key('keydown', right)).toBe(true);
  expect(key('keydown', { ...right, repeat: true })).toBe(true);
  key('keydown', { key: 'Shift', shiftKey: true });
  expect(key('keydown', { ...right, repeat: true, shiftKey: true })).toBe(false);
  key('keyup', { key: 'Shift' });
  expect(key('keydown', { ...right, repeat: true })).toBe(false);
  key('keyup', right);
  expect(key('keydown', right)).toBe(true);
});

it('leaves text input alone and cycles from the innermost panel past hidden siblings', () => {
  button.insertAdjacentHTML('afterend', '<div data-shortcut-panel="inner" tabindex="-1"><input></div><div hidden data-shortcut-panel="hidden" tabindex="-1"></div>');
  const input = document.querySelector('input')!;
  input.focus();
  expect(key('keydown', space)).toBe(true);
  expect(key('keyup', space)).toBe(true);
  expect(focusShortcutPanel(false)).toBe(true);
  expect(document.activeElement).toBe(button.parentElement);
  expect(focusShortcutPanel(true)).toBe(true);
  expect(document.activeElement).toBe(input.parentElement);
});
