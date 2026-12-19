import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SlideElement, TextElementPayload } from '@lumacast/composition';
import {
  type RichBody,
  type RichBoxStyle,
  type RichRange,
  boxStyleFromPayload,
  applyRunStyle,
  resolveRangeStyle,
  setListType,
  normalizeFontFamily,
  createCanvasMeasurer,
  runFontString,
} from '@lumacast/composition';
import { resolveInlineTextAlign, textLineBleedPadding, SELECTION_ACCENT } from '@lumacast/canvas';
import { useLatest } from '@renderer/hooks/use-latest';
import {
  blockLength,
  blockStructureChanged,
  bodyToHtml,
  domToBody,
  estimateMarkerWidthEm,
  placeCaret,
  placeRange,
  rangesEqual,
  readRange,
  splitBlockSelection,
} from './inline-text-model';
import {
  JUSTIFY_FOR_VERTICAL_ALIGN,
  ensureEditorStyle,
  frameTransform,
  initialBodyFor,
  textShadowStyle,
  textStrokeStyle,
} from './inline-text-style';
import { useInlineFontSize } from './inline-text-font-size';
import { useInlineTextMetrics } from './inline-text-metrics';
import { useRangeHighlight, useTextOverflowTop } from './inline-text-selection';
import { InlineTextToolbar } from './inline-text-toolbar';
import { hasPrimaryModifier } from '@lumacast/commands';
import { castApi } from '@renderer/runtime/cast-gateway';

// Re-exported: the model helpers live in inline-text-model.ts but tests (and
// any future caller) address them through this module.
export { blockMarkers, blockStructureChanged, bodyToHtml, domRangeFromRich, domToBody, richRangeFromDom } from './inline-text-model';
export type { BodyToHtmlOptions } from './inline-text-model';

interface InlineTextEditorProps {
  editingTextId: string;
  effectiveElements: SlideElement[];
  sceneOffsetX: number;
  sceneOffsetY: number;
  sceneScale: number;
  onCommit: (body: RichBody) => void;
  onCancel: () => void;
  onLiveChange?: (body: RichBody) => void;
}

const markerMeasurer = createCanvasMeasurer();

export function InlineTextEditor({ editingTextId, effectiveElements, sceneOffsetX, sceneOffsetY, sceneScale, onCommit, onCancel, onLiveChange }: InlineTextEditorProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const committedRef = useRef(false);
  const [range, setRange] = useState<RichRange | null>(null);
  // Whether the contentEditable host itself currently has DOM focus — drives
  // the highlight painted while a toolbar field holds focus. Independent of
  // the blur-guard/commit logic in handleBlur (which decides whether the
  // editor stays open).
  const [editorHasFocus, setEditorHasFocus] = useState(false);
  const platform = castApi.platform === 'darwin' ? 'darwin' : 'other';

  const element = effectiveElements.find((el) => el.id === editingTextId);
  const payload = element?.type === 'text' ? (element.payload as unknown as TextElementPayload) : null;
  const isBound = Boolean(payload?.binding);

  // The body lives in state (render-time derivations: auto-fit size, toolbar
  // state) and in a ref (synchronous reads inside event handlers). Both are
  // always written together, through setBody/renderBody only.
  const [body, setBodyState] = useState<RichBody>(() => initialBodyFor(payload));
  const bodyRef = useRef<RichBody>(body);
  const setBody = useCallback((next: RichBody) => {
    bodyRef.current = next;
    setBodyState(next);
  }, []);

  const box = useMemo<RichBoxStyle>(() => {
    const base = payload ? boxStyleFromPayload(payload) : ({} as RichBoxStyle);
    return { ...base, fontFamily: normalizeFontFamily(base.fontFamily || 'sans-serif') };
  }, [payload]);

  // Marker widths in em of the box font, from the same canvas measurer the
  // renderer wraps with, so a list block's text starts where the canvas starts it.
  const markerWidthEm = useCallback((marker: string) => {
    if (!box.fontSize || !Number.isFinite(box.fontSize)) return estimateMarkerWidthEm(marker);
    const width = markerMeasurer(marker, runFontString(box)) / box.fontSize;
    return Number.isFinite(width) && width > 0 ? width : estimateMarkerWidthEm(marker);
  }, [box]);

  // Re-render the DOM from the model and restore the caret. Used for structural
  // edits (style apply, list toggle, Enter, block merges) — NOT for plain typing.
  const renderBody = useCallback((next: RichBody, caret: RichRange | null) => {
    const root = editorRef.current;
    if (!root) return;
    setBody(next);
    root.innerHTML = bodyToHtml(next, box, { markerWidthEm });
    // Only restore the DOM selection when the editor itself holds DOM focus:
    // `Selection.addRange` into a contentEditable moves focus there, which
    // would yank focus off a toolbar field driving this edit and defeat
    // click-outside-to-commit. When the editor isn't focused the caret lives
    // in the `range` state and the highlight effect paints it.
    if (caret && document.activeElement === root) placeRange(root, caret);
    onLiveChange?.(next);
  }, [box, markerWidthEm, setBody, onLiveChange]);

  const syncRange = useCallback(() => {
    const root = editorRef.current;
    if (!root) return;
    // The DOM selection is elsewhere (a toolbar field) rather than stale when
    // this returns null; keep the last tracked range so a second toolbar-driven
    // edit still has its target.
    const next = readRange(root);
    if (next) setRange((current) => (rangesEqual(current, next) ? current : next));
  }, []);

  // Mount: paint the model into the DOM, focus, select all.
  const mountRef = useLatest({ box, markerWidthEm, syncRange });
  const payloadPresentRef = useLatest(Boolean(payload));
  useEffect(() => {
    const root = editorRef.current;
    if (!root || !payloadPresentRef.current) return;
    ensureEditorStyle();
    committedRef.current = false;
    root.innerHTML = bodyToHtml(bodyRef.current, mountRef.current.box, { markerWidthEm: mountRef.current.markerWidthEm });
    const focusAndSelect = () => {
      root.focus();
      const selection = window.getSelection();
      if (selection) selection.selectAllChildren(root);
      mountRef.current.syncRange();
    };
    if (typeof requestAnimationFrame !== 'function') {
      focusAndSelect();
      return;
    }
    const frame = requestAnimationFrame(focusAndSelect);
    return () => cancelAnimationFrame(frame);
    // Keyed on the edit target only: the model is painted once per edit.
  }, [editingTextId, mountRef, payloadPresentRef]);

  // The document's own selection event covers keyboard, mouse (including drags
  // that end outside the editor), and programmatic changes alike.
  useEffect(() => {
    document.addEventListener('selectionchange', syncRange);
    return () => document.removeEventListener('selectionchange', syncRange);
  }, [syncRange]);

  const handleFocus = useCallback(() => setEditorHasFocus(true), []);

  const textOverflowTop = useTextOverflowTop(editorRef, element?.height, sceneScale);
  useRangeHighlight(editorRef, range, editorHasFocus, body);

  const handleInput = useCallback(() => {
    if (composingRef.current) return;
    const root = editorRef.current;
    if (!root) return;
    const next = domToBody(root);
    if (blockStructureChanged(bodyRef.current, next)) {
      renderBody(next, readRange(root));
    } else {
      setBody(next);
      onLiveChange?.(next);
    }
    syncRange();
  }, [renderBody, setBody, onLiveChange, syncRange]);

  const commit = useCallback(() => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommit(bodyRef.current);
  }, [onCommit]);

  // A blur caused by interacting with the toolbar or its (portaled) ColorPicker
  // popover must not commit/close the editor. The toolbar's onMouseDown
  // preventDefault covers its buttons, but the popover panel is rendered in a
  // portal outside it, so detect that case here and keep the editor open.
  const handleBlur = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    setEditorHasFocus(false);
    const next = event.relatedTarget as HTMLElement | null;
    if (next && (toolbarRef.current?.contains(next) || next.closest('[data-popover-content]'))) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && (toolbarRef.current?.contains(active) || active.closest('[data-popover-content]'))) return;
    commit();
  }, [commit]);

  // A click on the frame beside the text (above or below it when the text is
  // shorter than the box) is a click in the box, not outside it: keep focus in
  // the editor and put the caret at the nearest end, as a document margin does.
  const handleFrameMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const root = editorRef.current;
    if (!root || event.target !== event.currentTarget) return;
    event.preventDefault();
    const rect = root.getBoundingClientRect();
    const atStart = event.clientY < rect.top;
    root.focus();
    const current = bodyRef.current;
    const lastIndex = current.length - 1;
    placeCaret(root, atStart ? { block: 0, offset: 0 } : { block: lastIndex, offset: blockLength(current[lastIndex]) });
    syncRange();
  }, [syncRange]);

  const applyToggle = useCallback((patch: Parameters<typeof applyRunStyle>[2]) => {
    const root = editorRef.current;
    if (!root || isBound) return;
    const current = readRange(root) ?? range;
    if (!current) return;
    const next = applyRunStyle(bodyRef.current, current, patch, box);
    renderBody(next, current);
    syncRange();
  }, [box, isBound, range, renderBody, syncRange]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    // Let the IME consume its confirmation and cancellation keys. Some
    // browsers send keyCode 229 even after compositionend.
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229 || event.key === 'Dead'
      || event.nativeEvent.getModifierState?.('AltGraph')) return;
    if (hasPrimaryModifier(event, platform) && !event.altKey && !event.shiftKey && !event.repeat) {
      const key = event.key.toLowerCase();
      if (key === 'b' || key === 'i' || key === 'u') {
        event.preventDefault();
        event.stopPropagation();
        if (isBound) return;
        const current = readRange(editorRef.current!) ?? range;
        const style = current ? resolveRangeStyle(bodyRef.current, current, box) : null;
        if (key === 'b') applyToggle({ weight: style?.bold.value ? 400 : 700 });
        if (key === 'i') applyToggle({ italic: !style?.italic.value });
        if (key === 'u') applyToggle({ underline: !style?.underline.value });
        return;
      }
    }
    if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.repeat) {
      event.preventDefault();
      committedRef.current = true;
      onCancel();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.repeat
      && (hasPrimaryModifier(event, platform) || (!event.metaKey && !event.ctrlKey))) {
      // Commit-and-close on Cmd/Ctrl+Enter; plain Enter inserts a new block.
      if (hasPrimaryModifier(event, platform)) {
        event.preventDefault();
        commit();
        return;
      }
      event.preventDefault();
      const root = editorRef.current;
      if (!root) return;
      const current = readRange(root) ?? range;
      if (!current) return;
      const caret = current.start;
      const next = splitBlockSelection(bodyRef.current, current);
      renderBody(next, { start: { block: caret.block + 1, offset: 0 }, end: { block: caret.block + 1, offset: 0 } });
      syncRange();
    }
  }, [applyToggle, box, commit, isBound, onCancel, platform, range, renderBody, syncRange]);

  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    // Insert sanitized plain text using the browser, then re-serialize: foreign
    // styling is dropped, line breaks become blocks on the next serialize.
    const lines = text.split(/\r?\n/);
    document.execCommand('insertText', false, lines.join('\n'));
    handleInput();
  }, [handleInput]);

  const applyListSet = useCallback((kind: 'bullet' | 'number' | null) => {
    const root = editorRef.current;
    if (!root || isBound) return;
    const current = readRange(root) ?? range;
    if (!current) return;
    const next = setListType(bodyRef.current, current, kind);
    renderBody(next, current);
    syncRange();
  }, [isBound, range, renderBody, syncRange]);

  const rangeStyle = useMemo(() => (range ? resolveRangeStyle(body, range, box) : null), [range, body, box]);

  // The display value is snapped (a size is an integer px on the canvas); a
  // fractional box size therefore shows a snapped number. We only compare the
  // committed draft against the value it STARTED at, so merely focusing and
  // blurring never writes the snapped display back onto the selection.
  const resolvedSize = rangeStyle?.fontSize.value ?? box.fontSize;
  const fontSizeDisplay = rangeStyle?.fontSize.mixed || !Number.isFinite(resolvedSize)
    ? ''
    : String(Math.round(resolvedSize));
  const { field: fontSizeField, commitDraft: commitFontSizeDraft } = useInlineFontSize({
    range,
    display: fontSizeDisplay,
    applyToggle,
    onEscape: () => {
      committedRef.current = true;
      onCancel();
    },
  });

  // Click-outside-to-commit. `handleBlur` only fires when DOM focus actually
  // moves to another focusable element, so a genuine outside click needs its
  // own detector. `pointerdown` fires BEFORE the focus change that blurs the
  // size field, so the field's pending draft is flushed into the body first,
  // then the body is committed. The "inside" set mirrors `handleBlur`'s: the
  // frame (which contains the editor), the toolbar, any portaled popover.
  useEffect(() => {
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (frameRef.current?.contains(target)) return;
      if (toolbarRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-popover-content]')) return;
      commitFontSizeDraft();
      commit();
    }
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [commit, commitFontSizeDraft]);

  // Everything below is null-safe because every hook must run on every render:
  // `element`/`payload` can be absent on the render where the editing target
  // has just disappeared, and the component returns null right after.
  const lineHeight = payload?.lineHeight ?? 1.25;
  const { baseFontSize, maxFontSizeEm } = useInlineTextMetrics({ element, payload, body, box, lineHeight });

  if (!element || !payload) return null;

  const left = sceneOffsetX + element.x * sceneScale;
  const top = sceneOffsetY + element.y * sceneScale;
  const width = element.width * sceneScale;
  const height = element.height * sceneScale;
  const fontSize = baseFontSize * sceneScale;
  const verticalAlign = payload.verticalAlign ?? 'middle';
  const textAlign = resolveInlineTextAlign(payload.alignment);
  // With line-height < 1 the glyphs overshoot their line boxes; the canvas
  // shifts top-aligned text up and bottom-aligned text down by that overshoot
  // (its frame "bleed"), and middle stays put. Mirror it as a negative margin.
  const bleed = textLineBleedPadding(fontSize * maxFontSizeEm, lineHeight);
  // Letter spacing is authored in px at the authored font size; scale it the
  // same way the canvas does (`buildBoxWithAutoFit`) so auto-fit shrinking and
  // the editor's own zoom (`sceneScale`) match the render exactly.
  const autoFitScale = payload.autoFit && payload.fontSize ? baseFontSize / payload.fontSize : 1;
  const letterSpacing = (box.letterSpacing ?? 0) * autoFitScale * sceneScale;

  return (
    <>
      {!isBound ? (
        <InlineTextToolbar
          toolbarRef={toolbarRef}
          left={left}
          top={Math.max(0, top + textOverflowTop - 46)}
          rangeStyle={rangeStyle}
          box={box}
          fontSize={fontSizeField}
          onToggle={applyToggle}
          onListChange={applyListSet}
        />
      ) : null}
      <div
        ref={frameRef}
        data-testid="inline-text-editor-frame"
        // Pointer-focus management only (see handleFrameMouseDown); the editable
        // child below is the semantic textbox.
        role="presentation"
        className="absolute z-10 flex flex-col"
        onMouseDown={handleFrameMouseDown}
        style={{
          left,
          top,
          width,
          height,
          justifyContent: JUSTIFY_FOR_VERTICAL_ALIGN[verticalAlign],
          overflow: 'visible',
          opacity: element.opacity,
          // `outline` never participates in the box model, so the selection
          // indicator cannot shift the text; -2px keeps it inside the frame edge.
          outline: `2px solid ${SELECTION_ACCENT}`,
          outlineOffset: '-2px',
          transform: frameTransform(element, payload, width, height),
          transformOrigin: 'top left',
        }}
      >
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          spellCheck={false}
          role="textbox"
          tabIndex={0}
          aria-label="Slide text"
          aria-multiline="true"
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={() => { composingRef.current = false; handleInput(); }}
          onFocus={handleFocus}
          onBlur={handleBlur}
          className="rt-editor bg-transparent outline-none"
          style={{
            flex: 'none',
            width: '100%',
            boxSizing: 'border-box',
            margin: 0,
            padding: 0,
            marginTop: verticalAlign === 'top' && bleed > 0 ? -bleed : undefined,
            marginBottom: verticalAlign === 'bottom' && bleed > 0 ? -bleed : undefined,
            fontSize,
            lineHeight,
            letterSpacing: letterSpacing !== 0 ? `${letterSpacing}px` : undefined,
            fontFamily: box.fontFamily,
            fontWeight: box.weight,
            fontStyle: box.italic ? 'italic' : 'normal',
            color: box.color,
            textAlign,
            textTransform: payload.caseTransform === 'uppercase' ? 'uppercase' : 'none',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'break-word',
            ...textStrokeStyle(payload, sceneScale),
            ...textShadowStyle(payload, sceneScale),
          }}
        />
      </div>
    </>
  );
}
