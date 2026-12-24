import { formatBytes, parseBytes } from '@lumacast/media-model';
import { cn, Input } from '@lumacast/ui';
import { useId, useState, type KeyboardEvent } from 'react';
import { smallestWords } from './messages';

interface SizeFieldProps {
  bytes: number | null;
  /** Says so in the empty field until the first number lands. A number that is out of date is dimmed. */
  measuring: boolean;
  /** The number is for several files. */
  several: boolean;
  /** Set when a typed size cannot be reached. */
  smallest: number | null;
  disabled: boolean;
  className?: string;
  onChange: (bytes: number) => void;
}

/** Shows the size of the result and takes one: "500 MB". */
export function SizeField({ bytes, measuring, several, smallest, disabled, className, onChange }: SizeFieldProps) {
  const [draft, setDraft] = useState<{ text: string; from: string } | null>(null);
  const noteId = useId();
  const shown = bytes === null ? '' : formatBytes(bytes);

  function commit() {
    // A new number may have landed meanwhile. Only what the person changed counts.
    const typed = draft === null || draft.text.trim() === draft.from ? null : parseBytes(draft.text);
    setDraft(null);
    if (typed !== null) onChange(typed);
  }
  function begin(field: HTMLInputElement) {
    setDraft({ text: shown, from: shown });
    field.select();
  }
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    const field = event.currentTarget;
    if (event.key === 'Enter') commit();
    if (event.key === 'Escape') setDraft(null);
    if (event.key === 'Enter' || event.key === 'Escape') requestAnimationFrame(() => { if (document.activeElement === field) field.select(); });
  }

  const old = measuring && !disabled && draft === null;
  const total = several && draft === null && shown ? `${shown} total` : '';
  const over = total || (old && !shown ? 'Measuring…' : '');
  const invalid = smallest !== null && draft === null;
  return <div aria-busy={old} className={cn('relative shrink-0', className)}>
    <Input size="lg" aria-label={several ? 'Total size' : 'Size'} aria-describedby={invalid ? noteId : undefined}
      disabled={disabled} invalid={invalid} value={draft?.text ?? shown} spellCheck={false} autoComplete="off"
      className={cn('w-full', total ? 'text-transparent' : old && 'text-tertiary')}
      onFocus={(event) => begin(event.currentTarget)} onMouseDown={(event) => {
        // The first press selects the whole size. Left alone it would put the caret where it lands.
        if (event.button !== 0 || draft !== null || disabled) return;
        event.preventDefault();
        event.currentTarget.focus();
        begin(event.currentTarget);
      }}
      onChange={(event) => setDraft({ text: event.target.value, from: draft?.from ?? shown })} onBlur={commit} onKeyDown={keyDown} />
    {over
      ? <span aria-hidden="true" className={cn('pointer-events-none absolute inset-0 flex items-center whitespace-nowrap px-2 text-label-sm', old && 'text-tertiary', disabled && 'opacity-50')}>{over}</span> : null}
    {invalid ? <p id={noteId} role="status"
      className="pointer-events-none absolute bottom-full left-0 z-20 mb-1.5 whitespace-nowrap rounded-container border border-primary bg-primary px-2 py-1.5 text-label-sm text-primary">
      {smallestWords(formatBytes(smallest))}
    </p> : null}
  </div>;
}
