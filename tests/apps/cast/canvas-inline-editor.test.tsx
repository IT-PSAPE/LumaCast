// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RichBody, SlideElement, TextElementPayload } from '@lumacast/composition';
import { InlineTextEditor } from '../../../apps/cast/renderer/features/canvas/inline-text-editor';
import { placeRange, readRange } from '../../../apps/cast/renderer/features/canvas/inline-text-model';
const gateway = vi.hoisted(() => ({ platform: 'darwin' }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: gateway }));

const payload: TextElementPayload = {
  text: 'First\nSecond', fontFamily: 'Arial', fontSize: 20, color: '#ffffff', alignment: 'left',
};

function element(overrides: Partial<TextElementPayload> = {}): SlideElement {
  return {
    id: 'text', slideId: 'slide', type: 'text', x: 10, y: 20, width: 200, height: 80,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
    payload: { ...payload, ...overrides },
  };
}

async function setup(overrides: Partial<TextElementPayload> = {}) {
  const onCommit = vi.fn<(body: RichBody) => void>();
  const onLiveChange = vi.fn<(body: RichBody) => void>();
  const onCancel = vi.fn();
  const result = render(
    <InlineTextEditor editingTextId="text" effectiveElements={[element(overrides)]}
      sceneOffsetX={5} sceneOffsetY={7} sceneScale={2}
      onCommit={onCommit} onCancel={onCancel} onLiveChange={onLiveChange} />,
  );
  const editor = screen.getByRole('textbox', { name: 'Slide text' });
  await waitFor(() => expect(document.activeElement).toBe(editor));
  return { ...result, editor, onCommit, onLiveChange, onCancel };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  Reflect.deleteProperty(document, 'execCommand');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('inline text editing', () => {
  it('uses platform Mod for formatting and commit, and plain Escape for cancel', async () => {
    const { editor, onCommit, onCancel, onLiveChange } = await setup();
    fireEvent.keyDown(editor, { key: 'b', ctrlKey: true });
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(editor, { key: 'Escape', metaKey: true });
    expect(onLiveChange).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: 'b', metaKey: true });
    expect(onLiveChange).toHaveBeenCalledOnce();
    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
    expect(onCommit).toHaveBeenCalledOnce();
  });

  it('formats the complete initial selection across blocks and commits once', async () => {
    const { editor, onCommit, onLiveChange } = await setup();
    expect(readRange(editor)).toEqual({ start: { block: 0, offset: 0 }, end: { block: 1, offset: 6 } });
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(onLiveChange).toHaveBeenLastCalledWith([
      { indent: 0, runs: [{ text: 'First', weight: 700 }] },
      { indent: 0, runs: [{ text: 'Second', weight: 700 }] },
    ]);
    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
    fireEvent.pointerDown(document.body);
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith(onLiveChange.mock.lastCall?.[0]);
  });

  it('applies formatting to a selected span and toggles lists', async () => {
    const { editor, onLiveChange } = await setup();
    placeRange(editor, { start: { block: 0, offset: 1 }, end: { block: 0, offset: 4 } });
    fireEvent(document, new Event('selectionchange'));
    fireEvent.click(screen.getByRole('button', { name: 'Italic' }));
    expect(onLiveChange.mock.lastCall?.[0][0].runs).toEqual([
      { text: 'F' }, { text: 'irs', italic: true }, { text: 't' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Bullet list' }));
    expect(onLiveChange.mock.lastCall?.[0][0].listType).toBe('bullet');
    fireEvent.click(screen.getByRole('button', { name: 'Numbered list' }));
    expect(onLiveChange.mock.lastCall?.[0][0].listType).toBe('number');
    fireEvent.click(screen.getByRole('button', { name: 'Numbered list' }));
    expect(onLiveChange.mock.lastCall?.[0][0].listType).toBeUndefined();
  }, 30000);

  it('flushes a size draft before outside commit without stealing toolbar focus', async () => {
    const { editor, onCommit, onLiveChange } = await setup();
    placeRange(editor, { start: { block: 0, offset: 1 }, end: { block: 0, offset: 3 } });
    fireEvent(document, new Event('selectionchange'));
    const size = screen.getByRole('spinbutton', { name: 'Font size' });
    size.focus();
    fireEvent.change(size, { target: { value: '32.6' } });
    expect(onLiveChange).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onLiveChange.mock.lastCall?.[0][0].runs).toEqual([
      { text: 'F' }, { text: 'ir', fontSize: 33 }, { text: 'st' },
    ]);
    expect(onCommit).toHaveBeenCalledWith(onLiveChange.mock.lastCall?.[0]);
    fireEvent.blur(size);
    expect(onCommit).toHaveBeenCalledOnce();
  });

  it('cancels from the size field without applying its draft', async () => {
    const { onCancel, onCommit, onLiveChange } = await setup();
    const size = screen.getByRole('spinbutton', { name: 'Font size' });
    size.focus();
    fireEvent.change(size, { target: { value: '75' } });
    fireEvent.keyDown(size, { key: 'Escape' });
    fireEvent.pointerDown(document.body);
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onLiveChange).not.toHaveBeenCalled();
  });

  it('keeps IME input local until composition ends and cancels with Escape', async () => {
    const { editor, onLiveChange, onCancel, onCommit } = await setup();
    fireEvent.compositionStart(editor);
    editor.innerHTML = '<div class="rt-block">入力</div>';
    fireEvent.input(editor);
    expect(onLiveChange).not.toHaveBeenCalled();
    fireEvent.compositionEnd(editor);
    expect(onLiveChange).toHaveBeenLastCalledWith([{ indent: 0, runs: [{ text: '入力' }] }]);
    fireEvent.keyDown(editor, { key: 'Escape' });
    fireEvent.pointerDown(document.body);
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('leaves IME confirmation and cancellation keys to the browser', async () => {
    const { editor, onCancel, onCommit, onLiveChange } = await setup();
    fireEvent.compositionStart(editor);
    for (const options of [
      { key: 'Enter' }, { key: 'Enter', ctrlKey: true }, { key: 'Escape' },
    ]) {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options });
      fireEvent(editor, event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(onLiveChange).not.toHaveBeenCalled();
    fireEvent.compositionEnd(editor);
    onLiveChange.mockClear();
    for (const options of [
      { key: 'Enter', isComposing: true }, { key: 'Escape', keyCode: 229 },
    ]) {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options });
      fireEvent(editor, event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(onLiveChange).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('splits a block at the caret and normalizes structural edits', async () => {
    const { editor, onLiveChange } = await setup();
    placeRange(editor, { start: { block: 0, offset: 2 }, end: { block: 0, offset: 2 } });
    fireEvent(document, new Event('selectionchange'));
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(onLiveChange.mock.lastCall?.[0]).toEqual([
      { indent: 0, runs: [{ text: 'Fi' }] },
      { indent: 0, runs: [{ text: 'rst' }] },
      { indent: 0, runs: [{ text: 'Second' }] },
    ]);
    expect(readRange(editor)?.start).toEqual({ block: 1, offset: 0 });
    editor.innerHTML = '<div class="rt-block">First</div><div class="rt-block">Second</div>';
    fireEvent.input(editor);
    expect(onLiveChange.mock.lastCall?.[0]).toHaveLength(2);
  });

  it('replaces the selected text with a line break on Enter', async () => {
    const { editor, onLiveChange } = await setup();
    placeRange(editor, { start: { block: 0, offset: 2 }, end: { block: 1, offset: 3 } });
    fireEvent(document, new Event('selectionchange'));
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(onLiveChange.mock.lastCall?.[0]).toEqual([
      { indent: 0, runs: [{ text: 'Fi' }] },
      { indent: 0, runs: [{ text: 'ond' }] },
    ]);
    expect(readRange(editor)?.start).toEqual({ block: 1, offset: 0 });
  });

  it('hides formatting for bound text and handles a missing target', async () => {
    const { rerender, editor } = await setup({ binding: { kind: 'clock' } });
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(editor).toBeTruthy();
    rerender(<InlineTextEditor editingTextId="missing" effectiveElements={[]}
      sceneOffsetX={0} sceneOffsetY={0} sceneScale={1} onCommit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole('textbox', { name: 'Slide text' })).toBeNull();
  });

  it('toggles decorations and commits a color through the toolbar', async () => {
    const { onLiveChange, onCommit } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Underline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Strikethrough' }));
    expect(onLiveChange.mock.lastCall?.[0][0].runs).toEqual([
      { text: 'First', underline: true, strikethrough: true },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Underline' }));
    expect(onLiveChange.mock.lastCall?.[0][0].runs).toEqual([{ text: 'First', strikethrough: true }]);
    const color = screen.getByDisplayValue('#ffffff');
    color.focus();
    fireEvent.change(color, { target: { value: '#ff0000' } });
    fireEvent.blur(color);
    expect(onLiveChange.mock.lastCall?.[0][0].runs).toEqual([
      { text: 'First', color: '#ff0000', strikethrough: true },
    ]);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('places the caret at the closest edge of the frame and ignores inside clicks', async () => {
    const { editor, onCommit } = await setup();
    vi.spyOn(editor, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect);
    const frame = screen.getByTestId('inline-text-editor-frame');
    fireEvent.mouseDown(frame, { clientY: 50 });
    expect(readRange(editor)?.start).toEqual({ block: 0, offset: 0 });
    fireEvent.mouseDown(frame, { clientY: 150 });
    expect(readRange(editor)?.start).toEqual({ block: 1, offset: 6 });
    fireEvent.pointerDown(frame);
    fireEvent.pointerDown(screen.getByRole('toolbar'));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('keeps the editor open for a portaled picker and commits on outside focus', async () => {
    const { editor, onCommit } = await setup();
    const portal = document.createElement('div');
    portal.dataset.popoverContent = '';
    const picker = document.createElement('input');
    portal.append(picker);
    document.body.append(portal);
    fireEvent.pointerDown(picker);
    picker.focus();
    expect(onCommit).not.toHaveBeenCalled();
    editor.focus();
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    expect(onCommit).toHaveBeenCalledOnce();
  });

  it('pastes plain text and normalizes a changed block structure', async () => {
    const { editor, onLiveChange } = await setup();
    const insert = vi.fn(() => {
      editor.innerHTML = '<div class="rt-block">Pasted</div><div class="rt-block">Line</div><div class="rt-block">End</div>';
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: insert });
    fireEvent.paste(editor, { clipboardData: { getData: () => '' } });
    expect(insert).not.toHaveBeenCalled();
    fireEvent.paste(editor, { clipboardData: { getData: (type: string) => type === 'text/plain' ? 'Pasted\r\nLine' : '<b>ignored</b>' } });
    expect(insert).toHaveBeenCalledWith('insertText', false, 'Pasted\nLine');
    expect(onLiveChange.mock.lastCall?.[0].map((block) => block.runs[0].text)).toEqual(['Pasted', 'Line', 'End']);
    expect(editor.querySelectorAll('[data-block]')).toHaveLength(3);
  });

  it('keeps the browser selection and DOM intact while typing within a block', async () => {
    const { editor, onLiveChange, onCommit } = await setup();
    const block = editor.firstElementChild!;
    block.firstChild!.textContent = 'First edited';
    placeRange(editor, { start: { block: 0, offset: 5 }, end: { block: 0, offset: 5 } });
    fireEvent.input(editor);
    expect(editor.firstElementChild).toBe(block);
    expect(readRange(editor)?.start).toEqual({ block: 0, offset: 5 });
    expect(onLiveChange.mock.lastCall?.[0][0].runs).toEqual([{ text: 'First edited' }]);
    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
    expect(onCommit).toHaveBeenCalledWith(onLiveChange.mock.lastCall?.[0]);
  });

  it('shows mixed sizes and applies a draft to the tracked selection after focus leaves', async () => {
    const { editor, onLiveChange } = await setup({
      format: 'rich', richBody: [{ indent: 0, runs: [{ text: 'A', fontSize: 30 }, { text: 'B' }] }],
    });
    const size = screen.getByRole('spinbutton', { name: 'Font size' }) as HTMLInputElement;
    expect(size.value).toBe('');
    size.focus();
    const outside = document.createElement('span');
    outside.textContent = 'Outside';
    document.body.append(outside);
    window.getSelection()!.selectAllChildren(outside);
    fireEvent(document, new Event('selectionchange'));
    fireEvent.change(size, { target: { value: '25' } });
    fireEvent.keyDown(size, { key: 'Enter' });
    expect(onLiveChange.mock.lastCall?.[0]).toEqual([{ indent: 0, runs: [{ text: 'AB', fontSize: 25 }] }]);
    expect(editor).toBeTruthy();
  });

  it.each([
    ['Bold', 'weight', 700],
    ['Italic', 'italic', true],
    ['Underline', 'underline', true],
    ['Strikethrough', 'strikethrough', true],
  ] as const)('enables %s on a mixed selection when the first run is already formatted', async (label, key, value) => {
    const { onLiveChange } = await setup({
      format: 'rich', richBody: [{ indent: 0, runs: [{ text: 'A', [key]: value }, { text: 'B' }] }],
    });
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(onLiveChange.mock.lastCall?.[0]).toEqual([{ indent: 0, runs: [{ text: 'AB', [key]: value }] }]);
  });

  it('cancels the scheduled focus when unmounted before the next frame', () => {
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 42));
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const { unmount } = render(<InlineTextEditor editingTextId="text" effectiveElements={[element()]}
      sceneOffsetX={0} sceneOffsetY={0} sceneScale={1} onCommit={vi.fn()} onCancel={vi.fn()} />);
    unmount();
    expect(cancel).toHaveBeenCalledWith(42);
  });

  it('focuses immediately without animation frames and uses estimated list markers for a zero-size box', () => {
    vi.stubGlobal('requestAnimationFrame', undefined);
    const onCommit = vi.fn();
    const view = render(<InlineTextEditor editingTextId="text" effectiveElements={[element({
      fontSize: 0, format: 'rich', richBody: [{ indent: 0, listType: 'bullet', runs: [{ text: 'Item' }] }],
    })]} sceneOffsetX={0} sceneOffsetY={0} sceneScale={1} onCommit={onCommit} onCancel={vi.fn()} />);
    const editor = screen.getByRole('textbox', { name: 'Slide text' });
    expect(document.activeElement).toBe(editor);
    expect(editor.querySelector('[data-marker]')?.getAttribute('style')).toContain('--rt-marker-w:1.1em');
    view.unmount();
    fireEvent.pointerDown(document.body);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('preserves text selection on toolbar buttons and permits focus in size fields', async () => {
    const { editor, onCommit } = await setup();
    const bold = screen.getByRole('button', { name: 'Bold' });
    const size = screen.getByRole('spinbutton', { name: 'Font size' });
    const buttonDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    fireEvent(bold, buttonDown);
    expect(buttonDown.defaultPrevented).toBe(true);
    const fieldDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    fireEvent(size, fieldDown);
    expect(fieldDown.defaultPrevented).toBe(false);
    size.focus();
    fireEvent.blur(editor, { relatedTarget: null });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('shows the box color for a mixed selection', async () => {
    await setup({ format: 'rich', richBody: [
      { indent: 0, runs: [{ text: 'Red', color: '#ff0000' }, { text: 'Default' }] },
    ] });
    expect(screen.getByDisplayValue('#ffffff')).toBeTruthy();
  });

  it.each(['top', 'bottom'] as const)('scales letter spacing and line bleed for %s-aligned auto-fit text', async (verticalAlign) => {
    const { editor } = await setup({
      autoFit: true, autoFitMaxFontSize: 50, fontSize: 20, lineHeight: 0.8,
      letterSpacing: 2, verticalAlign, caseTransform: 'uppercase',
    });
    const fontSize = Number.parseFloat(editor.style.fontSize);
    expect(fontSize).toBeGreaterThan(0);
    expect(Number.parseFloat(editor.style.letterSpacing)).toBeCloseTo(fontSize / 10);
    const margin = verticalAlign === 'top' ? editor.style.marginTop : editor.style.marginBottom;
    expect(Number.parseFloat(margin)).toBeCloseTo(-fontSize / 10);
    expect(editor.style.textTransform).toBe('uppercase');
    expect(screen.getByTestId('inline-text-editor-frame').style.justifyContent)
      .toBe(verticalAlign === 'top' ? 'flex-start' : 'flex-end');
  });
});
