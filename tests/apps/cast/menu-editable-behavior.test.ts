// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { menuCommandClaimRegistry } from '@lumacast/commands';
import { applyMenuContentEditableInsertion, applyMenuTextInsertion, consumeLiveMenuClaim, getMenuEditableTarget, isMenuScopeIgnored, isReadOnlyEditableTarget, noteMenuCommandKeydown, pasteClipboardTextIntoEditable, resetMenuCommandKeydownHistory, snapshotMenuTextInsertion, tryNativeEditCommand } from '../../../apps/cast/renderer/utils/menu-editable';

const api = vi.hoisted(() => ({ readClipboardText: vi.fn() }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: api }));
const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
let exec: ReturnType<typeof vi.fn>;

beforeEach(() => {
  exec = vi.fn().mockReturnValue(false);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
  api.readClipboardText.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
  else Reflect.deleteProperty(document, 'execCommand');
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
  vi.useRealTimers();
});

function input(value = 'Hello world'): HTMLInputElement {
  const element = document.createElement('input');
  element.value = value;
  document.body.append(element);
  element.focus();
  element.setSelectionRange(6, 11);
  return element;
}
function editable(): HTMLDivElement {
  const element = document.createElement('div');
  element.setAttribute('contenteditable', 'true');
  element.tabIndex = 0;
  element.textContent = 'Hello world';
  document.body.append(element);
  element.focus();
  const range = document.createRange();
  range.setStart(element.firstChild!, 0);
  range.setEnd(element.firstChild!, 5);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  return element;
}

describe('menu editing ownership', () => {
  it('recognizes nested editable and ignored scopes and read-only fields', () => {
    const field = input();
    field.readOnly = true;
    expect(getMenuEditableTarget(field)).toBe(field);
    expect(isReadOnlyEditableTarget(field)).toBe(true);
    expect(snapshotMenuTextInsertion(field)).toBeNull();
    const editor = editable();
    const child = document.createElement('span');
    editor.append(child);
    editor.dataset.shortcutsScope = 'ignore';
    expect(getMenuEditableTarget(child)).toBe(editor);
    expect(isMenuScopeIgnored(child)).toBe(true);
    expect(getMenuEditableTarget(document)).toBeNull();
    expect(isMenuScopeIgnored(document)).toBe(false);
    expect(isReadOnlyEditableTarget(editor)).toBe(false);
  });

  it('uses the browser-reported editable target when it is inside an editor', () => {
    const editor = editable();
    const child = document.createElement('span');
    editor.append(child);
    Object.defineProperty(child, 'isContentEditable', { value: true });
    expect(getMenuEditableTarget(child)).toBe(child);
  });

  it('inserts at the captured caret and notifies listeners when native insert is unavailable', () => {
    const field = input();
    const onInput = vi.fn();
    field.addEventListener('input', onInput);
    const captured = snapshotMenuTextInsertion(field)!;
    expect(applyMenuTextInsertion(captured, 'there')).toBe(true);
    expect(field.value).toBe('Hello there');
    expect(field.selectionStart).toBe(11);
    expect(onInput.mock.calls[0][0]).toMatchObject({ inputType: 'insertText', data: 'there' });
    expect(exec).toHaveBeenCalledWith('insertText', false, 'there');
  });

  it('pastes into a multiline field and leaves unsupported fields unchanged', async () => {
    const field = document.createElement('textarea');
    field.value = 'First\nSecond';
    document.body.append(field);
    field.focus();
    field.setSelectionRange(6, 12);
    api.readClipboardText.mockResolvedValueOnce('Third');
    await pasteClipboardTextIntoEditable(field);
    expect(field.value).toBe('First\nThird');
    const number = input();
    number.type = 'number';
    api.readClipboardText.mockResolvedValueOnce('123');
    await pasteClipboardTextIntoEditable(number);
    expect(number.value).toBe('');
  });

  it('leaves an empty clipboard and unavailable native commands harmless', async () => {
    const field = input();
    Reflect.deleteProperty(document, 'execCommand');
    expect(tryNativeEditCommand('paste')).toBe(false);
    api.readClipboardText.mockResolvedValueOnce('');
    await pasteClipboardTextIntoEditable(field);
    expect(field.value).toBe('Hello world');
  });

  it('uses native insertion when available and rejects changes since the snapshot', () => {
    const field = input();
    const captured = snapshotMenuTextInsertion(field)!;
    exec.mockReturnValue(true);
    expect(applyMenuTextInsertion(captured, 'there')).toBe(true);
    field.setSelectionRange(0, 0);
    expect(applyMenuTextInsertion(captured, 'there')).toBe(false);
    field.setSelectionRange(6, 11);
    field.value = 'changed';
    expect(applyMenuTextInsertion(captured, 'there')).toBe(false);
    field.remove();
    expect(applyMenuTextInsertion(captured, 'there')).toBe(false);
  });

  it('rejects unsupported input selections and native command exceptions', () => {
    const field = input();
    field.type = 'number';
    expect(snapshotMenuTextInsertion(field)).toBeNull();
    const editor = editable();
    expect(snapshotMenuTextInsertion(editor)).toBeNull();
    exec.mockImplementation(() => { throw new Error('unsupported'); });
    expect(tryNativeEditCommand('paste')).toBe(false);
    expect(applyMenuContentEditableInsertion(editor, 'new')).toBe(false);
    expect(editor.textContent).toBe('Hello world');
  });

  it('fails closed when a field cannot expose its selection or accept focus', () => {
    const field = input();
    const captured = snapshotMenuTextInsertion(field)!;
    vi.spyOn(field, 'focus').mockImplementation(() => { throw new Error('focus unavailable'); });
    expect(applyMenuTextInsertion(captured, 'replacement')).toBe(false);
    expect(field.value).toBe('Hello world');
    Object.defineProperty(field, 'selectionStart', { configurable: true, get() { throw new Error('selection unavailable'); } });
    expect(snapshotMenuTextInsertion(field)).toBeNull();
    const editor = editable();
    vi.spyOn(editor, 'focus').mockImplementation(() => { throw new Error('focus unavailable'); });
    expect(applyMenuContentEditableInsertion(editor, 'replacement')).toBe(false);
    expect(editor.textContent).toBe('Hello world');
  });

  it('keeps inserted text when caret placement is unavailable', () => {
    const field = input();
    const captured = snapshotMenuTextInsertion(field)!;
    vi.spyOn(field, 'setSelectionRange').mockImplementation(() => { throw new Error('selection unavailable'); });
    expect(applyMenuTextInsertion(captured, 'there')).toBe(true);
    expect(field.value).toBe('Hello there');
  });

  it('leaves empty, detached, or unfocused contenteditables untouched', () => {
    const editor = editable();
    expect(applyMenuContentEditableInsertion(editor, '')).toBe(false);
    input();
    expect(applyMenuContentEditableInsertion(editor, 'new')).toBe(false);
    editor.remove();
    expect(applyMenuContentEditableInsertion(editor, 'new')).toBe(false);
    expect(exec).not.toHaveBeenCalled();
  });

  it('falls back to clipboard text in the focused input and honors native paste', async () => {
    const field = input();
    api.readClipboardText.mockResolvedValue('there');
    await pasteClipboardTextIntoEditable(field);
    expect(field.value).toBe('Hello there');
    expect(api.readClipboardText).toHaveBeenCalledOnce();
    exec.mockReturnValue(true);
    await pasteClipboardTextIntoEditable(field);
    expect(api.readClipboardText).toHaveBeenCalledOnce();
    field.readOnly = true;
    await pasteClipboardTextIntoEditable(field);
    expect(api.readClipboardText).toHaveBeenCalledOnce();
  });

  it('does nothing if clipboard access fails or focus changes while awaiting it', async () => {
    const field = input();
    api.readClipboardText.mockRejectedValueOnce(new Error('denied'));
    await pasteClipboardTextIntoEditable(field);
    expect(field.value).toBe('Hello world');
    let resolve!: (value: string) => void;
    api.readClipboardText.mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    const pending = pasteClipboardTextIntoEditable(field);
    const other = input('other');
    resolve('secret');
    await pending;
    expect(field.value).toBe('Hello world');
    expect(other.value).toBe('other');
  });

  it('only pastes into contenteditable when the original selection remains intact', async () => {
    const editor = editable();
    api.readClipboardText.mockResolvedValueOnce('Goodbye');
    exec.mockImplementation((command) => command === 'insertText');
    await pasteClipboardTextIntoEditable(editor);
    expect(exec).toHaveBeenCalledWith('insertText', false, 'Goodbye');
    exec.mockClear();
    let resolve!: (value: string) => void;
    api.readClipboardText.mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    const pending = pasteClipboardTextIntoEditable(editor);
    const range = document.createRange();
    range.setStart(editor.firstChild!, 6);
    range.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    resolve('late');
    await pending;
    expect(exec).not.toHaveBeenCalledWith('insertText', false, 'late');
  });

  it('does not paste into a contenteditable when the selection disappears', async () => {
    const editor = editable();
    let resolve!: (value: string) => void;
    api.readClipboardText.mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    const pending = pasteClipboardTextIntoEditable(editor);
    window.getSelection()!.removeAllRanges();
    resolve('late');
    await pending;
    expect(exec).not.toHaveBeenCalledWith('insertText', false, 'late');
    api.readClipboardText.mockResolvedValueOnce('no selection');
    await pasteClipboardTextIntoEditable(editor);
    expect(exec).not.toHaveBeenCalledWith('insertText', false, 'no selection');
  });

  it('consumes only claims associated with a recent keyboard command', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    menuCommandClaimRegistry.claim('edit.copy');
    expect(consumeLiveMenuClaim('edit.copy')).toBe(false);
    noteMenuCommandKeydown(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }));
    menuCommandClaimRegistry.claim('edit.copy');
    expect(consumeLiveMenuClaim('edit.copy')).toBe(true);
    expect(consumeLiveMenuClaim('edit.copy')).toBe(false);
    vi.setSystemTime(1500);
    menuCommandClaimRegistry.claim('edit.copy');
    expect(consumeLiveMenuClaim('edit.copy')).toBe(false);
    noteMenuCommandKeydown(new KeyboardEvent('keydown', { key: 'x', altKey: true }));
    menuCommandClaimRegistry.claim('edit.cut');
    expect(consumeLiveMenuClaim('edit.cut')).toBe(false);
  });
});
