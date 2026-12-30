// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import { installSelectionRelease } from '../../../apps/cast/renderer/application/selection-release';

let uninstall: () => void;
beforeEach(() => {
  document.body.innerHTML = `
    <p id="log">line one</p><div id="editor" contenteditable="true">words</div>
    <span id="label" style="user-select: none">Label</span>
    <button id="menu" aria-haspopup="menu" style="user-select: none">Menu</button>`;
  uninstall = installSelectionRelease();
});
afterEach(() => { uninstall(); document.body.innerHTML = ''; });

const element = (id: string) => document.getElementById(id)!;
function selectIn(id: string) {
  window.getSelection()!.selectAllChildren(element(id));
}
const press = (id: string, button = 0) => element(id).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button }));
const selected = () => window.getSelection()!.toString();

it('lets go of selected text when the interface is pressed', () => {
  selectIn('log');
  press('log');
  expect(selected()).toBe('line one');
  press('label', 2);
  expect(selected()).toBe('line one');
  press('label');
  expect(selected()).toBe('');
});

it('keeps it for a menu that can copy it, and never touches an editor', () => {
  selectIn('log');
  press('menu');
  expect(selected()).toBe('line one');
  selectIn('editor');
  press('label');
  expect(selected()).toBe('words');
});
