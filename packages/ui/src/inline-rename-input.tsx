import { useEffect, useRef, type FocusEvent, type KeyboardEvent, type SyntheticEvent } from 'react';
import { cn } from './cn';

export interface InlineRenameInputProps {
  value: string;
  label: string;
  maxLength?: number;
  placeholder?: string;
  /** Match a wrapping label. The name itself is still a single line. */
  wrap?: boolean;
  /** Enter or blur commits the trimmed draft. The caller decides how to handle empty names. */
  onCommit: (name: string) => void;
  onCancel: () => void;
}

type Editor = HTMLInputElement | HTMLTextAreaElement;
const ROW = 'button, [role="button"], [role="treeitem"], [data-shortcut-id][tabindex]';

function stopPropagation(event: SyntheticEvent) {
  event.stopPropagation();
}

function selectName(input: Editor) {
  input.focus({ preventScroll: true });
  input.select();
  input.scrollLeft = input.scrollTop = 0;
}

/** Render inside the existing label so its font, weight, colour and line height stay in effect. */
export function InlineRenameInput({ value, label, maxLength, placeholder, wrap, onCommit, onCancel }: InlineRenameInputProps) {
  const input = useRef<Editor | null>(null);
  const settled = useRef(false);
  const opening = useRef(true);

  useEffect(() => {
    if (input.current) selectName(input.current);
    // A closing menu restores its trigger in a microtask, before the next user interaction.
    queueMicrotask(() => { opening.current = false; });
  }, []);

  function settle(draft: string | null) {
    // Removing a focused input can fire blur after Enter or Escape.
    if (settled.current) return;
    settled.current = true;
    if (draft === null) onCancel();
    else onCommit(draft.replace(/[\r\n]+/g, ' ').trim().slice(0, maxLength));
  }

  function onKeyDown(event: KeyboardEvent<Editor>) {
    // The surrounding row may also handle shortcuts or keyboard reordering.
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.getModifierState('AltGraph')) return;
    const row = event.currentTarget.closest<HTMLElement>(ROW);
    settle(event.key === 'Enter' ? event.currentTarget.value : null);
    queueMicrotask(() => {
      if (row?.isConnected && document.activeElement === document.body) row.focus({ preventScroll: true });
    });
  }

  function onBlur(event: FocusEvent<Editor>) {
    if (settled.current) return;
    const row = event.currentTarget.closest(ROW);
    const next = event.relatedTarget;
    if (opening.current && row && next instanceof HTMLElement
      && (next === row || (next.matches('[aria-haspopup="menu"]') && row.parentElement?.contains(next)))) {
      selectName(event.currentTarget);
      return;
    }
    settle(event.currentTarget.value);
  }

  const props = {
    ref: (element: Editor | null) => { input.current = element; },
    className: cn(
      'absolute inset-0 block size-full min-w-0 cursor-text appearance-none resize-none overflow-hidden rounded-none border-0 bg-transparent p-0 text-inherit [font:inherit] [letter-spacing:inherit] [text-align:inherit] focus:outline-none',
      wrap && 'break-words',
    ),
    'data-rename-field': 'input',
    'aria-label': label,
    defaultValue: value,
    maxLength,
    placeholder,
    spellCheck: false,
    onClick: stopPropagation,
    onDoubleClick: stopPropagation,
    onPointerDown: stopPropagation,
    onKeyDown,
    onBlur,
  };

  return (
    <span className="relative block max-h-[inherit] min-w-0 overflow-hidden">
      {/* Keep the original text in flow for auto-sized labels and wrapped titles. */}
      <span aria-hidden="true" className="invisible select-none">{value || '\u00a0'}</span>
      {wrap ? <textarea {...props} rows={1} /> : <input {...props} />}
    </span>
  );
}
