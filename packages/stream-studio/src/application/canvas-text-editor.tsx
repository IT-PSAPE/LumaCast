import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { MAX_SOURCE_TEXT_LENGTH, type StreamSource } from '@lumacast/stream-model';

const FLEX_ALIGNMENT = { top: 'flex-start', center: 'center', bottom: 'flex-end' } as const;

export interface CanvasTextEditorProps {
  source: StreamSource;
  /** Places the editor over the source. */
  style: CSSProperties;
  /** Window pixels per canvas pixel. */
  scale: number;
  isDarwin: boolean;
  onChange: (text: string) => void;
  onCancel: () => void;
  onDone: () => void;
}

/**
 * Types into a text source where it stands. The canvas keeps drawing the text, so what is on air never blinks; this
 * lays the same lines over it, unseen, to supply the caret and the selection. Follow `drawTextSource` when it changes.
 */
export function CanvasTextEditor({ source, style, scale, isDarwin, onChange, onCancel, onDone }: CanvasTextEditorProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  /** The Enter that opened the text may still be held, and everything is selected. */
  const isOpeningKeyHeld = useRef(true);
  const textStyle = source.textStyle;
  useLayoutEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);
  // The canvas takes the focus back, so its keys work right after typing. Losing the focus is what ends the edit.
  const focusCanvas = () => inputRef.current?.closest<HTMLElement>('.stage-surface')?.focus({ preventScroll: true });
  return (
    <div className="canvas-text-editor" style={{ ...style, justifyContent: FLEX_ALIGNMENT[textStyle?.verticalAlignment ?? 'top'] }}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.target === inputRef.current) return;
        event.preventDefault();
        inputRef.current?.focus({ preventScroll: true });
      }}
      onDoubleClick={(event) => event.stopPropagation()} onContextMenu={(event) => event.stopPropagation()}>
      <textarea ref={inputRef} aria-label={`Text of ${source.name}`} value={source.text ?? 'Text'} maxLength={MAX_SOURCE_TEXT_LENGTH} spellCheck={false}
        style={{
          caretColor: source.color ?? '#ffffff', fontFamily: textStyle && `"${textStyle.fontFamily.replace(/["\\]/g, '\\$&')}", sans-serif`,
          fontSize: (textStyle?.fontSize ?? 48) * scale, fontWeight: textStyle?.bold ? 700 : 400, fontStyle: textStyle?.italic ? 'italic' : 'normal',
          textAlign: textStyle?.horizontalAlignment,
        }}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onDone}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (!event.repeat) isOpeningKeyHeld.current = false;
          if (isOpeningKeyHeld.current) { event.preventDefault(); return; }
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') onCancel();
          else if (event.key !== 'Enter' || !(isDarwin ? event.metaKey : event.ctrlKey)) return;
          event.preventDefault();
          focusCanvas();
        }} />
    </div>
  );
}
