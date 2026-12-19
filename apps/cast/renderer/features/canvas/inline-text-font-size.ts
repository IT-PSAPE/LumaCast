import { useCallback, useRef, useState, type KeyboardEvent } from 'react';
import type { RichRange, applyRunStyle } from '@lumacast/composition';
import { rangesEqual } from './inline-text-model';

interface UseInlineFontSizeOptions {
  range: RichRange | null;
  // Snapped size of the current selection (empty when mixed).
  display: string;
  applyToggle: (patch: Parameters<typeof applyRunStyle>[2]) => void;
  // Escape inside the field cancels the whole editor.
  onEscape: () => void;
}

export interface InlineFontSizeField {
  value: string;
  onChange: (raw: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onBlur: () => void;
}

// Draft handling for the toolbar's font-size field. `draft === null` means
// "not editing": the field shows the resolved selection value. While focused it
// holds the raw text being typed and is only applied on Enter/blur when changed.
export function useInlineFontSize({ range, display, applyToggle, onEscape }: UseInlineFontSizeOptions) {
  const [draft, setDraft] = useState<string | null>(null);
  const startRef = useRef('');
  // Synchronous mirror of the draft so the Enter/blur handlers never commit
  // twice (React state is stale inside the same tick) and so a stale draft can
  // be abandoned when the selection it was editing is no longer the selection.
  const pendingRef = useRef<string | null>(null);
  const rangeRef = useRef<RichRange | null>(null);

  // Apply a typed/stepped size with the clamp and non-finite guard. Only called
  // on a real commit, never per keystroke.
  const applyFontSize = useCallback((raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === '') return;
    const next = Number(trimmed);
    if (!Number.isFinite(next)) return;
    applyToggle({ fontSize: Math.max(1, Math.round(next)) });
  }, [applyToggle]);

  // The single path shared by Enter, blur and click-outside, so Enter's own
  // blur cannot apply twice. Written only when it changed from the value it
  // started at (focus-then-blur writes nothing) and only while it still
  // targets the selection it was started on.
  const commitDraft = useCallback(() => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setDraft(null);
    if (pending === null || pending === startRef.current) return;
    if (!rangesEqual(range, rangeRef.current)) return;
    applyFontSize(pending);
  }, [applyFontSize, range]);

  const field: InlineFontSizeField = {
    value: draft ?? display,
    onChange: (raw) => {
      if (pendingRef.current === null) {
        startRef.current = display;
        rangeRef.current = range;
      }
      pendingRef.current = raw;
      setDraft(raw);
    },
    onKeyDown: (event) => {
      if (event.key === 'Escape') {
        // Abandon the draft without writing it, then cancel the editor exactly
        // as Escape on the editor body does.
        event.preventDefault();
        pendingRef.current = null;
        setDraft(null);
        onEscape();
        return;
      }
      if (event.key === 'Enter') {
        // Commit before blurring: commitDraft clears the pending ref, so the
        // blur it triggers is a no-op rather than a second apply.
        event.preventDefault();
        commitDraft();
        event.currentTarget.blur();
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        // A step is a complete edit: apply immediately. Suppress the native
        // number-input step so only this mechanism handles the keypress.
        event.preventDefault();
        const base = Number(pendingRef.current ?? display);
        if (Number.isFinite(base)) {
          const stepped = Math.max(1, Math.round(base) + (event.key === 'ArrowUp' ? 1 : -1));
          applyFontSize(String(stepped));
          pendingRef.current = String(stepped);
          startRef.current = String(stepped);
          rangeRef.current = range;
          setDraft(String(stepped));
        }
      }
    },
    onBlur: commitDraft,
  };

  return { field, commitDraft };
}
