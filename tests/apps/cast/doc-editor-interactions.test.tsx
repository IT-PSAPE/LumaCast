// @vitest-environment jsdom
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DocEditor, { type Block, type DocEditorHandle, type LyricDocument } from '@renderer/components/form/doc-editor';

const clipboard = vi.hoisted(() => ({
  readClipboardText: vi.fn<() => Promise<string>>(),
  writeClipboardText: vi.fn<(text: string) => Promise<void>>(),
}));
const platform = vi.hoisted(() => ({ value: 'darwin' }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { ...clipboard, get platform() { return platform.value; } } }));

const initial: Block[] = [
  { id: 'one', content: 'First line\nSecond line' },
  { id: 'two', content: 'Third line', startsVerse: true },
  { id: 'three', content: 'Last line' },
];

function mountEditor(blocks: Block[] = initial, options: { disabled?: boolean; tooLongIds?: ReadonlySet<string>; lines?: number } = {}) {
  const ref = createRef<DocEditorHandle>();
  const changes = vi.fn<(doc: LyricDocument) => void>();
  const active = vi.fn<(id: string) => void>();
  const view = render(<DocEditor ref={ref} initialBlocks={blocks} initialLinesPerSlide={options.lines} disabled={options.disabled}
    tooLongIds={options.tooLongIds} onChange={changes} onActiveBlockChange={active} />);
  return {
    ...view, ref, changes, active,
    doc: () => changes.mock.lastCall![0],
    contents: () => changes.mock.lastCall![0].blocks.map(b => b.content),
  };
}

const slide = (n: number) => screen.getByRole('textbox', { name: `Slide ${n} lyrics` }) as HTMLTextAreaElement;
const button = (name: string) => screen.getByRole('button', { name });
function key(el: Element, keyName: string, modifiers: KeyboardEventInit = {}) {
  return fireEvent.keyDown(el, { key: keyName, ...modifiers });
}
function caret(el: HTMLTextAreaElement, start: number, end = start) {
  act(() => { el.focus(); el.setSelectionRange(start, end); });
}
function paste(el: HTMLTextAreaElement, text: string) {
  return fireEvent.paste(el, { clipboardData: { getData: () => text } });
}
async function chooseAction(n: number, label: string) {
  fireEvent.click(button(`More for slide ${n}`));
  const item = (await screen.findByText(label, { selector: 'span' })).closest('button')!;
  expect(item.getAttribute('role')).toBe('menuitem');
  fireEvent.click(item);
}

beforeEach(() => {
  platform.value = 'darwin';
  clipboard.readClipboardText.mockReset().mockResolvedValue('');
  clipboard.writeClipboardText.mockReset().mockResolvedValue();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('lyric document editing', () => {
  it('reports its initial document and follows imperative activation, focus and line regrouping', () => {
    const editor = mountEditor(initial, { lines: 2 });
    expect(editor.doc()).toEqual({ blocks: initial, linesPerSlide: 2 });
    expect(editor.active).toHaveBeenLastCalledWith('one');
    act(() => editor.ref.current!.activateBlock('two'));
    expect(editor.active).toHaveBeenLastCalledWith('two');
    expect(document.activeElement).not.toBe(slide(2));
    act(() => editor.ref.current!.activateBlock('missing'));
    act(() => editor.ref.current!.focus());
    expect(document.activeElement).toBe(slide(2));
    expect(slide(2).selectionStart).toBe('Third line'.length);
    act(() => editor.ref.current!.setLinesPerSlide(1));
    expect(editor.contents()).toEqual(['First line', 'Second line', 'Third line', 'Last line']);
    expect(editor.doc().linesPerSlide).toBe(1);
    fireEvent.click(button('Undo'));
    expect(editor.doc()).toEqual({ blocks: initial, linesPerSlide: 2 });
    fireEvent.click(button('Redo'));
    expect(editor.doc().linesPerSlide).toBe(1);
    act(() => editor.ref.current!.setLinesPerSlide(99));
    expect(editor.doc().linesPerSlide).toBe(4);
    const changes = editor.changes.mock.calls.length;
    act(() => editor.ref.current!.setLinesPerSlide(4));
    expect(editor.changes).toHaveBeenCalledTimes(changes);
  });

  it('coalesces typing, restores the caret and invalidates redo on new edits', () => {
    const editor = mountEditor();
    caret(slide(2), 5);
    fireEvent.change(slide(2), { target: { value: 'Third bright line' } });
    fireEvent.change(slide(2), { target: { value: 'Third bright light' } });
    expect(editor.contents()[1]).toBe('Third bright light');
    key(slide(2), 'z', { metaKey: true });
    expect(editor.contents()[1]).toBe('Third line');
    expect(document.activeElement).toBe(slide(2));
    key(slide(2), 'z', { metaKey: true, shiftKey: true });
    expect(editor.contents()[1]).toBe('Third bright light');
    key(slide(2), 'z', { metaKey: true });
    fireEvent.change(slide(2), { target: { value: 'New words' } });
    expect((button('Redo') as HTMLButtonElement).disabled).toBe(true);
    key(slide(2), 'y', { metaKey: true });
    expect(editor.contents()[1]).toBe('New words');
  });

  it('splits a full slide at the selection and rejoins it with backspace', () => {
    const editor = mountEditor();
    caret(slide(1), 'First line'.length);
    expect(key(slide(1), 'Enter')).toBe(false);
    expect(editor.contents()).toEqual(['First line', 'Second line', 'Third line', 'Last line']);
    expect(document.activeElement).toBe(slide(2));
    expect(slide(2).selectionStart).toBe(0);
    key(slide(2), 'Backspace');
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Last line']);
    expect(slide(1).selectionStart).toBe('First line'.length);
    key(slide(1), 'z', { metaKey: true });
    expect(editor.contents()).toHaveLength(4);
  });

  it('leaves native newlines and composition alone and splits empty lines at the boundary', () => {
    const editor = mountEditor([{ id: 'a', content: 'Hi' }], { lines: 3 });
    caret(slide(1), 2);
    expect(key(slide(1), 'Enter')).toBe(true);
    expect(key(slide(1), 'Enter', { shiftKey: true })).toBe(true);
    fireEvent.keyDown(slide(1), { key: 'Enter', isComposing: true });
    fireEvent.change(slide(1), { target: { value: 'Hi\n' } });
    caret(slide(1), 3);
    key(slide(1), 'Enter');
    expect(editor.contents()).toEqual(['Hi', '']);
    key(slide(2), 'Backspace');
    expect(editor.contents()).toEqual(['Hi']);
    caret(slide(1), 0);
    key(slide(1), 'Backspace');
    expect(editor.contents()).toEqual(['Hi']);
  });

  it('moves the caret across slide boundaries while preserving normal in-text navigation', () => {
    mountEditor();
    caret(slide(1), 2);
    expect(key(slide(1), 'ArrowUp')).toBe(true);
    expect(key(slide(1), 'ArrowDown')).toBe(true);
    caret(slide(1), 14);
    expect(key(slide(1), 'ArrowUp', { shiftKey: true })).toBe(true);
    expect(key(slide(1), 'ArrowDown')).toBe(false);
    expect(document.activeElement).toBe(slide(2));
    expect(slide(2).selectionStart).toBe(0);
    key(slide(2), 'ArrowUp');
    expect(document.activeElement).toBe(slide(1));
    expect(slide(1).selectionStart).toBe(slide(1).value.length);
  });

  it('pastes single lines into selections and lays out multi-verse text with the caret before the suffix', () => {
    const editor = mountEditor([{ id: 'one', content: 'Start end', startsVerse: true }], { lines: 2 });
    caret(slide(1), 6, 9);
    expect(paste(slide(1), 'here')).toBe(false);
    expect(editor.contents()).toEqual(['Start here']);
    expect(slide(1).selectionStart).toBe(10);
    caret(slide(1), 6, 10);
    paste(slide(1), 'one\r\ntwo\r\n\r\nthree\r\nfour');
    expect(editor.contents()).toEqual(['Start one\ntwo', 'three\nfour']);
    expect(editor.doc().blocks[1].startsVerse).toBe(true);
    expect(document.activeElement).toBe(slide(2));
    expect(slide(2).selectionStart).toBe('three\nfour'.length);
    fireEvent.click(button('Undo'));
    expect(editor.contents()).toEqual(['Start here']);
    caret(slide(1), 6, 10);
    paste(slide(1), 'one\ntwo');
    expect(editor.contents()).toEqual(['Start one\ntwo']);
    expect(slide(1).selectionStart).toBe('Start one\ntwo'.length);
  });

  it('normalizes clipboard shortcuts and handles empty or failed clipboard reads', async () => {
    const editor = mountEditor([{ id: 'one', content: 'before after' }]);
    caret(slide(1), 7);
    clipboard.readClipboardText.mockResolvedValueOnce('middle ');
    expect(key(slide(1), 'v', { metaKey: true })).toBe(false);
    await waitFor(() => expect(editor.contents()).toEqual(['before middle after']));
    clipboard.readClipboardText.mockResolvedValueOnce('');
    key(slide(1), 'v', { metaKey: true });
    await act(async () => {});
    expect(editor.contents()).toEqual(['before middle after']);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    clipboard.readClipboardText.mockRejectedValueOnce(new Error('Unavailable'));
    key(slide(1), 'v', { metaKey: true });
    await waitFor(() => expect(log).toHaveBeenCalledWith('[DocEditor] clipboard failed', expect.any(Error)));
    expect(editor.contents()).toEqual(['before middle after']);
  });

  it('splits long slides and duplicates them from the menu', async () => {
    const editor = mountEditor(initial, { tooLongIds: new Set(['one']) });
    expect(screen.getByText('Too long')).toBeTruthy();
    await chooseAction(1, 'Split');
    expect(editor.contents()).toEqual(['First line', 'Second line', 'Third line', 'Last line']);
    await chooseAction(2, 'Duplicate');
    expect(editor.contents()).toEqual(['First line', 'Second line', 'Second line', 'Third line', 'Last line']);
  });

  it('moves and deletes slides from their menus', async () => {
    const editor = mountEditor();
    await chooseAction(2, 'Move down');
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Last line', 'Third line']);
    await chooseAction(3, 'Move up');
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Last line']);
  });

  it('deletes the first slide and focuses the next slide', async () => {
    const editor = mountEditor();
    await chooseAction(1, 'Delete');
    expect(editor.contents()).toEqual(['Third line', 'Last line']);
    expect(document.activeElement).toBe(slide(1));
    expect(slide(1).selectionStart).toBe(0);
  });

  it('adds a slide below the chosen row', async () => {
    const editor = mountEditor();
    await chooseAction(2, 'Add slide below');
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', '', 'Last line']);
    expect(document.activeElement).toBe(slide(3));
  });

  it('keeps an empty slide and locks editing and shortcuts while disabled', async () => {
    const editor = mountEditor([{ id: 'one', content: '' }], { disabled: true });
    expect(slide(1).readOnly).toBe(true);
    expect(screen.queryByRole('button', { name: /More for slide/ })).toBeNull();
    expect((button('Add slide') as HTMLButtonElement).disabled).toBe(true);
    key(slide(1), 'd', { metaKey: true });
    paste(slide(1), 'ignored');
    act(() => editor.ref.current!.setLinesPerSlide(4));
    expect(editor.contents()).toEqual(['']);
    expect(editor.doc().linesPerSlide).toBe(2);
    editor.rerender(<DocEditor ref={editor.ref} initialBlocks={initial} onChange={editor.changes} />);
    fireEvent.change(slide(1), { target: { value: 'Only' } });
    await chooseAction(1, 'Delete');
    expect(editor.contents()).toEqual(['']);
    expect(screen.getByPlaceholderText('Paste or type lyrics')).toBe(slide(1));
  });
});

describe('finding and replacing lyrics', () => {
  it('navigates matches, supports case sensitivity and replaces one match at a time', () => {
    const editor = mountEditor([
      { id: 'a', content: 'Love love' },
      { id: 'b', content: 'LOVE and love' },
    ]);
    expect(key(slide(1), 'f', { metaKey: true })).toBe(false);
    const find = screen.getByLabelText('Find');
    const replacement = screen.getByLabelText('Replace with');
    expect((button('Next match') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(find, { target: { value: 'love' } });
    expect(screen.getByTestId('doc-find-count').textContent).toBe('4 matches');
    expect(document.querySelectorAll('mark')).toHaveLength(4);
    key(find, 'Enter', { shiftKey: true });
    expect(screen.getByTestId('doc-find-count').textContent).toBe('4 of 4');
    expect(editor.active).toHaveBeenLastCalledWith('b');
    key(find, 'Enter');
    expect(screen.getByTestId('doc-find-count').textContent).toBe('1 of 4');
    fireEvent.click(button('Match case'));
    expect(screen.getByTestId('doc-find-count').textContent).toBe('2 matches');
    fireEvent.change(replacement, { target: { value: 'peace' } });
    key(replacement, 'Enter');
    expect(editor.contents()).toEqual(['Love peace', 'LOVE and love']);
    expect(screen.getByTestId('doc-find-count').textContent).toBe('1 of 1');
    fireEvent.click(button('Replace'));
    expect(editor.contents()).toEqual(['Love peace', 'LOVE and peace']);
    expect(screen.getByTestId('doc-find-count').textContent).toBe('No matches');
    expect((button('Replace') as HTMLButtonElement).disabled).toBe(true);
    key(screen.getByTestId('doc-list'), 'z', { metaKey: true });
    expect(editor.contents()).toEqual(['Love peace', 'LOVE and love']);
    key(find, 'Escape');
    expect(screen.queryByLabelText('Find')).toBeNull();
    expect(document.activeElement).toBe(button('Find and replace'));
  });

  it('replaces all nonoverlapping matches and clears the count when the query or lyrics change', () => {
    const editor = mountEditor([{ id: 'a', content: 'aaaa aa' }, { id: 'b', content: 'AA' }]);
    fireEvent.click(button('Find and replace'));
    const find = screen.getByLabelText('Find');
    fireEvent.change(find, { target: { value: 'aa' } });
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'a' } });
    fireEvent.click(button('Replace all'));
    expect(editor.contents()).toEqual(['aa a', 'a']);
    expect(screen.getByTestId('doc-find-count').textContent).toBe('4 replaced');
    fireEvent.change(find, { target: { value: 'absent' } });
    expect(screen.getByTestId('doc-find-count').textContent).toBe('No matches');
    fireEvent.change(find, { target: { value: '' } });
    expect(screen.queryByTestId('doc-find-count')).toBeNull();
    fireEvent.click(button('Close find and replace'));
    fireEvent.click(button('Find and replace'));
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'a' } });
    fireEvent.click(button('Replace all'));
    expect(screen.getByTestId('doc-find-count').textContent).toBe('4 replaced');
    fireEvent.change(slide(1), { target: { value: 'another song' } });
    expect(screen.getByTestId('doc-find-count').textContent).toBe('2 matches');
    fireEvent.click(button('Undo'));
    expect(editor.contents()).toEqual(['aa a', 'a']);
  });
});

function row(n: number): HTMLDivElement {
  return slide(n).closest('[data-block-id]') as HTMLDivElement;
}

function selectEverySlide(n = 1) {
  const el = slide(n);
  caret(el, 0, el.value.length);
  expect(key(el, 'a', { metaKey: true })).toBe(false);
  return document.activeElement as HTMLElement;
}

function setRowBounds(n: number, top: number, bottom: number) {
  vi.spyOn(row(n), 'getBoundingClientRect').mockReturnValue({
    x: 0, y: top, left: 0, right: 100, top, bottom, width: 100, height: bottom - top, toJSON: () => ({}),
  });
}

describe('slide selection', () => {
  it('escalates select-all from text, duplicates selected slides and keeps one empty slide on delete', () => {
    const editor = mountEditor();
    caret(slide(1), 0);
    expect(key(slide(1), 'a', { metaKey: true })).toBe(true);
    expect(row(1).dataset.selected).toBeUndefined();
    const root = selectEverySlide();
    expect([1, 2, 3].map(n => row(n).dataset.selected)).toEqual(['true', 'true', 'true']);
    key(root, 'd', { metaKey: true });
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Last line', 'First line\nSecond line', 'Third line', 'Last line']);
    expect([4, 5, 6].map(n => row(n).dataset.selected)).toEqual(['true', 'true', 'true']);
    key(root, 'Delete');
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Last line']);
    selectEverySlide();
    key(document.activeElement!, 'Backspace');
    expect(editor.contents()).toEqual(['']);
    expect(document.activeElement).toBe(slide(1));
    key(slide(1), 'z', { metaKey: true });
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Last line']);
  });

  it('selects a range with the pointer, moves it at boundaries and clears it on escape or click', () => {
    vi.stubGlobal('PointerEvent', MouseEvent);
    const editor = mountEditor();
    setRowBounds(1, 0, 20);
    setRowBounds(2, 30, 50);
    setRowBounds(3, 60, 80);
    const list = screen.getByTestId('doc-list');
    caret(slide(1), 2);
    fireEvent.pointerDown(list, { button: 0, clientX: 10, clientY: 32 });
    fireEvent.pointerMove(window, { clientX: 11, clientY: 33 });
    expect(row(2).dataset.selected).toBeUndefined();
    fireEvent.pointerMove(window, { clientX: 30, clientY: 48 });
    expect(row(2).dataset.selected).toBe('true');
    expect(row(1).dataset.selected).toBeUndefined();
    fireEvent.pointerUp(window);
    const root = document.activeElement!;
    key(root, 'ArrowUp');
    expect(editor.contents()).toEqual(['Third line', 'First line\nSecond line', 'Last line']);
    key(root, 'ArrowUp');
    expect(editor.contents()).toEqual(['Third line', 'First line\nSecond line', 'Last line']);
    key(root, 'ArrowDown');
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Last line']);
    key(root, 'Escape');
    expect(row(2).dataset.selected).toBeUndefined();
    selectEverySlide();
    fireEvent.pointerDown(list, { button: 0, clientX: 5, clientY: 90 });
    fireEvent.pointerUp(window);
    expect(row(1).dataset.selected).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('copies and cuts selected slides only after a successful clipboard write', async () => {
    const editor = mountEditor();
    const root = selectEverySlide(2);
    key(root, 'c', { metaKey: true });
    expect(clipboard.writeClipboardText).toHaveBeenLastCalledWith('First line\nSecond line\n\nThird line\n\nLast line');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    clipboard.writeClipboardText.mockRejectedValueOnce(new Error('Clipboard unavailable'));
    key(root, 'x', { metaKey: true });
    await waitFor(() => expect(log).toHaveBeenCalledWith('[DocEditor] clipboard failed', expect.any(Error)));
    expect(editor.contents()).toHaveLength(3);
    key(root, 'x', { metaKey: true });
    await waitFor(() => expect(editor.contents()).toEqual(['']));
    key(slide(1), 'z', { metaKey: true });
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Last line']);
  });

  it('focuses the end of a slide when its row is clicked', () => {
    mountEditor();
    fireEvent.click(row(2).firstElementChild!);
    expect(document.activeElement).toBe(slide(2));
    expect(slide(2).selectionStart).toBe('Third line'.length);
  });
});

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
    this.isPrimary = init.isPrimary ?? true;
  }
}

describe('dragging lyric slides', () => {
  it('reorders on a pointer drop and restores the previous order with undo', async () => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    const editor = mountEditor();
    setRowBounds(1, 0, 20);
    setRowBounds(2, 30, 50);
    setRowBounds(3, 60, 80);
    caret(slide(1), 1, 4);
    fireEvent.pointerDown(row(1).firstElementChild!, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document, { button: 0, clientX: 10, clientY: 18 });
    await waitFor(() => expect(row(1).style.position).toBe('relative'));
    expect(document.activeElement).not.toBe(slide(1));
    fireEvent.pointerMove(document, { button: 0, clientX: 10, clientY: 70 });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    fireEvent.pointerUp(document, { button: 0, clientX: 10, clientY: 70 });
    await waitFor(() => expect(editor.contents()).toEqual(['Third line', 'Last line', 'First line\nSecond line']));
    key(document.activeElement!, 'z', { metaKey: true });
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Last line']);
    // dnd-kit suppresses the click following a drag until its sensor detaches.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 75)); });
  });
});

describe('editor interaction boundaries', () => {
  it('cancels a selection gesture when the pointer is canceled', () => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    const editor = mountEditor();
    setRowBounds(1, 0, 20);
    setRowBounds(2, 30, 50);
    setRowBounds(3, 60, 80);
    const list = screen.getByTestId('doc-list');
    fireEvent.pointerDown(list, { button: 0, clientX: 10, clientY: 32 });
    fireEvent.pointerMove(window, { clientX: 30, clientY: 48 });
    expect(row(2).dataset.selected).toBe('true');
    fireEvent.pointerCancel(window);
    fireEvent.pointerMove(window, { clientX: 30, clientY: 75 });
    expect(row(2).dataset.selected).toBeUndefined();
    expect(row(3).dataset.selected).toBeUndefined();
    expect(editor.contents()).toHaveLength(3);
  });

  it('duplicates the focused or active slide and adds below the active slide', () => {
    const editor = mountEditor();
    caret(slide(2), 2);
    key(slide(2), 'd', { metaKey: true });
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Third line', 'Last line']);
    fireEvent.click(button('Add slide'));
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Third line', '', 'Last line']);
    key(screen.getByTestId('doc-list'), 'd', { metaKey: true });
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Third line', '', '', 'Last line']);
  });

  it('pastes into the middle of text and ignores blank multiline clipboard data', () => {
    const editor = mountEditor([{ id: 'a', content: 'start suffix' }], { lines: 1 });
    caret(slide(1), 5);
    paste(slide(1), ' one\ntwo');
    expect(editor.contents()).toEqual(['start one', 'two suffix']);
    expect(document.activeElement).toBe(slide(2));
    expect(slide(2).selectionStart).toBe(3);
    caret(slide(2), 0, 3);
    paste(slide(2), '\r\n  \r\n');
    expect(editor.contents()).toEqual(['start one', 'two suffix']);
    paste(slide(2), '\n  new line  \n');
    expect(editor.contents()).toEqual(['start one', 'new line suffix']);
    expect(slide(2).selectionStart).toBe(8);
  });

  it('moves active focus to a surviving slide after regrouping and restores it on undo', () => {
    const editor = mountEditor([
      { id: 'a', content: 'one' }, { id: 'b', content: 'two' }, { id: 'c', content: 'three' },
    ], { lines: 1 });
    act(() => editor.ref.current!.activateBlock('b'));
    act(() => editor.ref.current!.setLinesPerSlide(2));
    expect(editor.contents()).toEqual(['one\ntwo', 'three']);
    expect(editor.active).toHaveBeenLastCalledWith('c');
    fireEvent.click(button('Undo'));
    expect(editor.contents()).toEqual(['one', 'two', 'three']);
    expect(document.activeElement).toBe(slide(2));
  });

  it('keeps composition and modified Enter events available to the input or dialog', () => {
    const editor = mountEditor();
    caret(slide(1), 10);
    expect(fireEvent.keyDown(slide(1), { key: 'Enter', isComposing: true })).toBe(true);
    expect(key(slide(1), 'Enter', { metaKey: true })).toBe(true);
    expect(key(slide(1), 'Enter', { shiftKey: true })).toBe(true);
    expect(editor.contents()).toEqual(initial.map(b => b.content));
  });

  it('prevents changes while locked even if an input event is delivered', () => {
    const editor = mountEditor(initial, { disabled: true });
    fireEvent.change(slide(1), { target: { value: 'not saved' } });
    paste(slide(1), 'not saved');
    key(slide(1), 'v', { metaKey: true });
    expect(clipboard.readClipboardText).not.toHaveBeenCalled();
    expect(editor.contents()).toEqual(initial.map(b => b.content));
  });
});

describe('multiline paste caret placement', () => {
  it('places the caret after pasted whitespace when the original suffix continues the line', () => {
    const editor = mountEditor([{ id: 'a', content: 'start suffix' }], { lines: 2 });
    caret(slide(1), 6);
    paste(slide(1), 'one\ntwo ');
    expect(editor.contents()).toEqual(['start one\ntwo suffix']);
    expect(slide(1).selectionStart).toBe('start one\ntwo '.length);
  });

  it('moves the caret to the next slide when pasted text ends in a newline', () => {
    const editor = mountEditor([{ id: 'a', content: 'start suffix' }], { lines: 2 });
    caret(slide(1), 6);
    paste(slide(1), 'one\ntwo\n');
    expect(editor.contents()).toEqual(['start one\ntwo', 'suffix']);
    expect(document.activeElement).toBe(slide(2));
    expect(slide(2).selectionStart).toBe(0);
  });
});

describe('editing lifecycle and shortcuts', () => {
  it('starts a new undo step after typing pauses', () => {
    vi.useFakeTimers();
    try {
      const editor = mountEditor([{ id: 'a', content: 'One' }]);
      caret(slide(1), 3);
      fireEvent.change(slide(1), { target: { value: 'One two' } });
      act(() => { vi.advanceTimersByTime(600); });
      fireEvent.change(slide(1), { target: { value: 'One two three' } });
      act(() => { vi.advanceTimersByTime(1001); });
      fireEvent.change(slide(1), { target: { value: 'One two three four' } });
      key(slide(1), 'z', { metaKey: true });
      expect(editor.contents()).toEqual(['One two three']);
      key(slide(1), 'z', { metaKey: true });
      expect(editor.contents()).toEqual(['One']);
      expect((button('Undo') as HTMLButtonElement).disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('merges a slide into an empty previous slide without adding a blank line', () => {
    const editor = mountEditor([{ id: 'a', content: '' }, { id: 'b', content: 'Lyrics' }]);
    caret(slide(2), 0);
    key(slide(2), 'Backspace');
    expect(editor.doc().blocks).toEqual([{ id: 'a', content: 'Lyrics' }]);
    expect(slide(1).selectionStart).toBe(0);
    key(slide(1), 'z', { metaKey: true });
    expect(editor.contents()).toEqual(['', 'Lyrics']);
  });

  it('keeps find input editing separate and reselects the query on a repeated shortcut', async () => {
    const editor = mountEditor([{ id: 'a', content: 'one one' }]);
    key(slide(1), 'f', { metaKey: true });
    const find = screen.getByLabelText('Find') as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(find));
    fireEvent.change(find, { target: { value: 'one' } });
    key(find, 'd', { metaKey: true });
    expect(editor.contents()).toEqual(['one one']);
    key(find, 'f', { metaKey: true });
    expect(find.selectionStart).toBe(0);
    expect(find.selectionEnd).toBe(3);
    fireEvent.click(button('Find and replace'));
    expect(screen.queryByLabelText('Find')).toBeNull();
  });

  it('wraps the current replacement and leaves unmatched slides unchanged on replace all', () => {
    const editor = mountEditor([{ id: 'a', content: 'One one' }, { id: 'b', content: 'Quiet' }]);
    fireEvent.click(button('Find and replace'));
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'one' } });
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'one' } });
    fireEvent.click(button('Previous match'));
    expect(screen.getByTestId('doc-find-count').textContent).toBe('2 of 2');
    fireEvent.click(button('Replace'));
    expect(editor.contents()).toEqual(['One one', 'Quiet']);
    expect(screen.getByTestId('doc-find-count').textContent).toBe('1 of 2');
    fireEvent.click(button('Replace all'));
    expect(editor.contents()).toEqual(['one one', 'Quiet']);
    expect(screen.getByTestId('doc-find-count').textContent).toBe('2 replaced');
  });

  it('does not drag from a focused textarea, menu or locked row', async () => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    const editor = mountEditor();
    caret(slide(1), 1);
    fireEvent.pointerDown(slide(1), { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(document, { clientX: 5, clientY: 20 });
    fireEvent.pointerUp(document);
    expect(row(1).style.position).not.toBe('relative');
    const more = button('More for slide 1');
    fireEvent.click(more);
    const menuItem = await screen.findByText('Duplicate', { selector: 'span' });
    fireEvent.pointerDown(menuItem, { button: 0 });
    fireEvent.pointerMove(document, { clientX: 50, clientY: 50 });
    fireEvent.pointerUp(document);
    expect(editor.contents()).toEqual(initial.map(b => b.content));
    key(menuItem, 'Escape');
    fireEvent.pointerDown(more, { button: 0 });
    fireEvent.pointerUp(document);
    editor.rerender(<DocEditor initialBlocks={initial} disabled onChange={editor.changes} />);
    fireEvent.pointerDown(row(1).firstElementChild!, { button: 0 });
    fireEvent.pointerMove(document, { clientX: 50, clientY: 50 });
    fireEvent.pointerUp(document);
    expect(row(1).style.position).not.toBe('relative');
  });
});

describe('empty and asynchronous editing', () => {
  it('starts with an editable placeholder and adds another slide', () => {
    const editor = mountEditor([]);
    expect(screen.getByPlaceholderText('Paste or type lyrics')).toBe(slide(1));
    expect(editor.contents()).toEqual(['']);
    fireEvent.click(button('Add slide'));
    expect(editor.contents()).toEqual(['', '']);
    expect(document.activeElement).toBe(slide(2));
  });

  it('keeps the caret at the last lyric when a paste ends in a blank line', () => {
    const editor = mountEditor([{ id: 'a', content: '' }], { lines: 2 });
    caret(slide(1), 0);
    paste(slide(1), 'one\ntwo\n');
    expect(editor.contents()).toEqual(['one\ntwo']);
    expect(slide(1).selectionStart).toBe('one\ntwo'.length);
  });

  it('discards a clipboard read that finishes after the editor is locked', async () => {
    const editor = mountEditor([{ id: 'a', content: 'Saved' }]);
    let finishRead!: (value: string) => void;
    clipboard.readClipboardText.mockReturnValueOnce(new Promise(resolve => { finishRead = resolve; }));
    caret(slide(1), 5);
    key(slide(1), 'v', { metaKey: true });
    editor.rerender(<DocEditor initialBlocks={[{ id: 'a', content: 'Saved' }]} disabled onChange={editor.changes} />);
    await act(async () => { finishRead(' late'); });
    expect(editor.contents()).toEqual(['Saved']);
  });

  it('disables splitting when a flagged slide has a single word', async () => {
    const editor = mountEditor([{ id: 'a', content: 'One' }], { tooLongIds: new Set(['a']) });
    fireEvent.click(button('More for slide 1'));
    const split = (await screen.findByText('Split', { selector: 'span' })).closest('button')!;
    expect(split.getAttribute('aria-disabled') === 'true' || split.disabled).toBe(true);
    fireEvent.click(split);
    expect(editor.contents()).toEqual(['One']);
  });
});

describe('literal lyric search', () => {
  it('highlights and replaces at original text offsets when case folding changes length', () => {
    const editor = mountEditor([{ id: 'a', content: 'İstanbul A+B' }]);
    fireEvent.click(button('Find and replace'));
    const find = screen.getByLabelText('Find');
    const replacement = screen.getByLabelText('Replace with');
    fireEvent.change(find, { target: { value: 's' } });
    expect(document.querySelector('mark')?.textContent).toBe('s');
    fireEvent.change(replacement, { target: { value: '!' } });
    fireEvent.click(button('Replace'));
    expect(editor.contents()).toEqual(['İ!tanbul A+B']);
    fireEvent.change(find, { target: { value: 'A+B' } });
    fireEvent.click(button('Replace all'));
    expect(editor.contents()).toEqual(['İ!tanbul !']);
  });

  it('uses Unicode case folding for equivalent Greek letters', () => {
    const editor = mountEditor([{ id: 'a', content: 'Σ ς σ' }]);
    fireEvent.click(button('Find and replace'));
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'σ' } });
    expect(screen.getByTestId('doc-find-count').textContent).toBe('3 matches');
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'x' } });
    fireEvent.click(button('Replace all'));
    expect(editor.contents()).toEqual(['x x x']);
  });
});

describe('delayed cut operations', () => {
  function selectRow(n: number) {
    const list = screen.getByTestId('doc-list');
    const y = (n - 1) * 30 + 2;
    fireEvent.pointerDown(list, { button: 0, clientX: 10, clientY: y });
    fireEvent.pointerMove(window, { clientX: 30, clientY: y + 10 });
    fireEvent.pointerUp(window);
  }

  function prepareCut() {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    const editor = mountEditor();
    setRowBounds(1, 0, 20);
    setRowBounds(2, 30, 50);
    setRowBounds(3, 60, 80);
    selectRow(2);
    let finishWrite!: () => void;
    let failWrite!: (error: Error) => void;
    clipboard.writeClipboardText.mockReturnValueOnce(new Promise<void>((resolve, reject) => {
      finishWrite = resolve;
      failWrite = reject;
    }));
    key(document.activeElement!, 'x', { metaKey: true });
    expect(clipboard.writeClipboardText).toHaveBeenLastCalledWith('Third line');
    return {
      editor,
      finishWrite: () => act(async () => { finishWrite(); }),
      failWrite: () => act(async () => { failWrite(new Error('Clipboard unavailable')); }),
    };
  }

  it('cuts only the original slides when selection changes before the write completes', async () => {
    const { editor, finishWrite } = prepareCut();
    selectRow(3);
    await finishWrite();
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Last line']);
    expect(row(2).dataset.selected).toBe('true');
  });

  it('keeps edited lyrics when the original cut contents have changed', async () => {
    const { editor, finishWrite } = prepareCut();
    fireEvent.change(slide(2), { target: { value: 'Edited line' } });
    expect(row(2).dataset.selected).toBe('true');
    await finishWrite();
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Edited line', 'Last line']);
  });

  it('keeps all slides when the editor locks before the write completes', async () => {
    const { editor, finishWrite } = prepareCut();
    editor.rerender(<DocEditor initialBlocks={initial} disabled onChange={editor.changes} />);
    await finishWrite();
    expect(editor.contents()).toEqual(initial.map(b => b.content));
  });

  it('keeps the new selection when the original slide was already deleted', async () => {
    const { editor, finishWrite } = prepareCut();
    key(document.activeElement!, 'Delete');
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Last line']);
    setRowBounds(2, 30, 50);
    selectRow(2);
    await finishWrite();
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Last line']);
    expect(row(2).dataset.selected).toBe('true');
  });

  it('preserves lyrics and the new selection when the delayed clipboard write fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { editor, failWrite } = prepareCut();
    selectRow(3);
    await failWrite();
    expect(editor.contents()).toEqual(initial.map(b => b.content));
    expect(row(3).dataset.selected).toBe('true');
    expect(log).toHaveBeenCalledWith('[DocEditor] clipboard failed', expect.any(Error));
  });

  it('does not apply a cut after the editor unmounts', async () => {
    const { editor, finishWrite } = prepareCut();
    const calls = editor.changes.mock.calls.length;
    editor.unmount();
    await finishWrite();
    expect(editor.changes).toHaveBeenCalledTimes(calls);
  });

  it('does not steal focus from a toolbar control when a cut completes', async () => {
    const { editor, finishWrite } = prepareCut();
    const find = button('Find and replace');
    act(() => find.focus());
    await finishWrite();
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Last line']);
    expect(document.activeElement).toBe(find);
  });
});

describe('delayed paste operations', () => {
  function startPaste() {
    const editor = mountEditor();
    let finishRead!: (text: string) => void;
    clipboard.readClipboardText.mockReturnValueOnce(new Promise(resolve => { finishRead = resolve; }));
    caret(slide(2), 5);
    key(slide(2), 'v', { metaKey: true });
    return { editor, finishRead: () => act(async () => { finishRead(' inserted'); }) };
  }

  it('ignores a clipboard read after the slide was edited', async () => {
    const { editor, finishRead } = startPaste();
    fireEvent.change(slide(2), { target: { value: 'New lyrics' } });
    await finishRead();
    expect(editor.contents()).toEqual(['First line\nSecond line', 'New lyrics', 'Last line']);
  });

  it('ignores a clipboard read after focus moved to another slide', async () => {
    const { editor, finishRead } = startPaste();
    caret(slide(3), 0);
    await finishRead();
    expect(editor.contents()).toEqual(initial.map(b => b.content));
    expect(document.activeElement).toBe(slide(3));
  });

  it('ignores a clipboard read after the caret moved within the slide', async () => {
    const { editor, finishRead } = startPaste();
    caret(slide(2), 0);
    await finishRead();
    expect(editor.contents()).toEqual(initial.map(b => b.content));
  });

  it('ignores a clipboard read after leaving and returning to the same slide', async () => {
    const { editor, finishRead } = startPaste();
    caret(slide(3), 0);
    caret(slide(2), 5);
    await finishRead();
    expect(editor.contents()).toEqual(initial.map(b => b.content));
  });

  it('ignores a clipboard read after editing and restoring the original text', async () => {
    const { editor, finishRead } = startPaste();
    fireEvent.change(slide(2), { target: { value: 'Temporary edit' } });
    fireEvent.change(slide(2), { target: { value: 'Third line' } });
    caret(slide(2), 5);
    await finishRead();
    expect(editor.contents()).toEqual(initial.map(b => b.content));
  });
});

describe('history and focus boundaries', () => {
  it('keeps only the most recent hundred layout changes in undo history', () => {
    const editor = mountEditor([{ id: 'a', content: 'One' }], { lines: 3 });
    act(() => {
      // The 101st change evicts the original layout from the bounded history.
      for (let i = 0; i < 101; i += 1) editor.ref.current!.setLinesPerSlide(i % 2 === 0 ? 1 : 2);
    });
    expect(editor.doc().linesPerSlide).toBe(1);
    const list = screen.getByTestId('doc-list');
    act(() => {
      for (let i = 0; i < 101; i += 1) {
        list.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
      }
    });
    expect(editor.doc().linesPerSlide).toBe(1);
    expect((button('Undo') as HTMLButtonElement).disabled).toBe(true);
    expect((button('Redo') as HTMLButtonElement).disabled).toBe(false);
    key(list, 'y', { metaKey: true });
    expect(editor.doc().linesPerSlide).toBe(2);
  });

  it.each(['Replace', 'Replace all'])('returns focus to the editor when %s removes the last match', (action) => {
    const editor = mountEditor([{ id: 'a', content: 'One' }]);
    fireEvent.click(button('Find and replace'));
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'one' } });
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'Two' } });
    const replace = button(action);
    act(() => replace.focus());
    fireEvent.click(replace);
    expect(editor.contents()).toEqual(['Two']);
    const root = document.activeElement!;
    expect(root.getAttribute('role')).toBe('presentation');
    key(root, 'z', { metaKey: true });
    expect(editor.contents()).toEqual(['One']);
  });

  it('places the caret at the next verse when a paste ends in a blank line', () => {
    const editor = mountEditor([{ id: 'a', content: '\nsuffix' }]);
    caret(slide(1), 0);
    paste(slide(1), 'one\ntwo\n');
    expect(editor.contents()).toEqual(['one\ntwo', 'suffix']);
    expect(document.activeElement).toBe(slide(2));
    expect(slide(2).selectionStart).toBe(0);
  });
});

describe('multi-slide selection boundaries', () => {
  it('moves and duplicates a contiguous range while preserving its order', () => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    const editor = mountEditor([
      { id: 'a', content: 'A' }, { id: 'b', content: 'B' },
      { id: 'c', content: 'C' }, { id: 'd', content: 'D' },
    ]);
    for (let n = 1; n <= 4; n += 1) setRowBounds(n, (n - 1) * 30, (n - 1) * 30 + 20);
    const list = screen.getByTestId('doc-list');
    fireEvent.pointerDown(list, { button: 0, clientX: 5, clientY: 35 });
    fireEvent.pointerMove(window, { clientX: 20, clientY: 75 });
    fireEvent.pointerUp(window);
    expect([1, 2, 3, 4].map(n => row(n).dataset.selected)).toEqual([undefined, 'true', 'true', undefined]);
    const root = document.activeElement!;
    key(root, 'ArrowUp');
    expect(editor.contents()).toEqual(['B', 'C', 'A', 'D']);
    key(root, 'ArrowUp');
    expect(editor.contents()).toEqual(['B', 'C', 'A', 'D']);
    key(root, 'ArrowDown');
    key(root, 'ArrowDown');
    expect(editor.contents()).toEqual(['A', 'D', 'B', 'C']);
    key(root, 'ArrowDown');
    expect(editor.contents()).toEqual(['A', 'D', 'B', 'C']);
    key(root, 'd', { metaKey: true });
    expect(editor.contents()).toEqual(['A', 'D', 'B', 'C', 'B', 'C']);
    key(root, 'Delete');
    expect(editor.contents()).toEqual(['A', 'D', 'B', 'C']);
  });
});

describe('search and selection cancellation', () => {
  it('keeps empty searches and missing replacements harmless when using Enter', () => {
    const editor = mountEditor();
    key(slide(1), 'z', { metaKey: true });
    key(slide(1), 'y', { metaKey: true });
    fireEvent.click(button('Find and replace'));
    const find = screen.getByLabelText('Find');
    const replace = screen.getByLabelText('Replace with');
    key(find, 'Enter');
    key(replace, 'Enter');
    fireEvent.change(find, { target: { value: 'absent' } });
    key(find, 'Enter', { shiftKey: true });
    key(replace, 'Enter');
    expect(screen.getByTestId('doc-find-count').textContent).toBe('No matches');
    expect(editor.contents()).toEqual(initial.map(b => b.content));
    key(find, 'Escape');
    expect(screen.queryByLabelText('Find')).toBeNull();
  });

  it('scrolls the matching slide into view as search moves between slides', () => {
    const editor = mountEditor();
    const scroll = vi.fn();
    row(2).scrollIntoView = scroll;
    fireEvent.click(button('Find and replace'));
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'line' } });
    fireEvent.click(button('Next match'));
    fireEvent.click(button('Next match'));
    fireEvent.click(button('Next match'));
    expect(editor.active).toHaveBeenLastCalledWith('two');
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('ignores secondary-button selection and clears an interrupted drag', () => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    mountEditor();
    setRowBounds(1, 0, 20);
    setRowBounds(2, 30, 50);
    setRowBounds(3, 60, 80);
    const list = screen.getByTestId('doc-list');
    fireEvent.pointerDown(list, { button: 2, clientX: 5, clientY: 35 });
    fireEvent.pointerMove(window, { clientX: 20, clientY: 45 });
    expect(row(2).dataset.selected).toBeUndefined();
    fireEvent.pointerDown(list, { button: 0, clientX: 5, clientY: 35 });
    fireEvent.pointerMove(window, { clientX: 20, clientY: 45 });
    fireEvent.pointerMove(window, { clientX: 25, clientY: 46 });
    expect(row(2).dataset.selected).toBe('true');
    fireEvent.pointerCancel(window);
    fireEvent.pointerMove(window, { clientX: 25, clientY: 75 });
    expect(row(2).dataset.selected).toBeUndefined();
    expect(row(3).dataset.selected).toBeUndefined();
  });
});

describe('consecutive layout changes', () => {
  it('recovers focus when a second regroup snapshots a slide removed by the first', () => {
    const editor = mountEditor([
      { id: 'a', content: 'One' }, { id: 'b', content: 'Two' }, { id: 'c', content: 'Three' },
    ], { lines: 1 });
    caret(slide(2), 1);
    act(() => {
      editor.ref.current!.setLinesPerSlide(2);
      editor.ref.current!.setLinesPerSlide(1);
    });
    expect(editor.contents()).toEqual(['One', 'Two', 'Three']);
    key(screen.getByTestId('doc-list'), 'z', { metaKey: true });
    expect(editor.contents()).toEqual(['One\nTwo', 'Three']);
    expect(document.activeElement).toBe(slide(2));
    key(slide(2), 'z', { metaKey: true });
    expect(editor.doc().blocks.map(b => b.id)).toEqual(['a', 'b', 'c']);
  });

  it('regroups irregular slides even when the requested line count is unchanged', () => {
    const editor = mountEditor([{ id: 'a', content: 'One' }, { id: 'b', content: 'Two' }], { lines: 2 });
    act(() => editor.ref.current!.setLinesPerSlide(2));
    expect(editor.contents()).toEqual(['One\nTwo']);
    fireEvent.click(button('Undo'));
    expect(editor.contents()).toEqual(['One', 'Two']);
  });
});

describe('editor-wide keyboard commands', () => {
  it('leaves row buttons in control of their keys', () => {
    const editor = mountEditor();
    selectEverySlide();
    const more = button('More for slide 2');
    act(() => more.focus());
    key(more, 'Delete');
    key(more, 'Backspace');
    key(more, 'd', { metaKey: true });
    expect(editor.contents()).toEqual(initial.map(b => b.content));
  });

  it('requires the platform modifier and rejects extra modifiers, composition and repeated commands', () => {
    const editor = mountEditor();
    const input = slide(1);
    caret(input, 0);
    for (const modifiers of [
      { ctrlKey: true },
      { metaKey: true, ctrlKey: true },
      { metaKey: true, altKey: true },
      { metaKey: true, shiftKey: true },
    ]) key(input, 'd', modifiers);
    fireEvent.keyDown(input, { key: 'd', metaKey: true, isComposing: true });
    fireEvent.keyDown(input, { key: 'd', metaKey: true, repeat: true });
    expect(editor.contents()).toEqual(initial.map(b => b.content));
    key(input, 'v', { metaKey: true, ctrlKey: true });
    expect(clipboard.readClipboardText).not.toHaveBeenCalled();
    platform.value = 'linux';
    key(input, 'd', { metaKey: true });
    expect(editor.contents()).toHaveLength(3);
    key(input, 'd', { ctrlKey: true });
    expect(editor.contents()).toHaveLength(4);
  });

  it('keeps modified Enter out of find and replace actions', () => {
    const editor = mountEditor([{ id: 'a', content: 'one one' }]);
    fireEvent.click(button('Find and replace'));
    const find = screen.getByLabelText('Find');
    const replace = screen.getByLabelText('Replace with');
    fireEvent.change(find, { target: { value: 'one' } });
    fireEvent.change(replace, { target: { value: 'two' } });
    key(find, 'Enter', { metaKey: true });
    key(replace, 'Enter', { shiftKey: true });
    key(replace, 'Enter', { metaKey: true });
    fireEvent.keyDown(replace, { key: 'Enter', isComposing: true });
    expect(editor.contents()).toEqual(['one one']);
    key(replace, 'Enter');
    expect(editor.contents()).toEqual(['two one']);
  });

  it('duplicates the active slide when focus is on the toolbar', () => {
    const editor = mountEditor();
    act(() => editor.ref.current!.activateBlock('two'));
    const find = button('Find and replace');
    act(() => find.focus());
    key(find, 'd', { metaKey: true });
    expect(editor.contents()).toEqual(['First line\nSecond line', 'Third line', 'Third line', 'Last line']);
    expect(document.activeElement).toBe(slide(3));
  });

  it('selects all slides from the toolbar and returns to text editing on click', () => {
    const editor = mountEditor();
    const find = button('Find and replace');
    act(() => find.focus());
    key(find, 'a', { metaKey: true });
    expect([1, 2, 3].map(n => row(n).dataset.selected)).toEqual(['true', 'true', 'true']);
    caret(slide(2), 3);
    fireEvent.click(slide(2));
    expect([1, 2, 3].map(n => row(n).dataset.selected)).toEqual([undefined, undefined, undefined]);
    expect(slide(2).selectionStart).toBe(3);
    expect(editor.contents()).toEqual(initial.map(b => b.content));
  });
});
