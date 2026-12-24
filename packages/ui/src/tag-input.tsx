import { useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { cv } from './cv';
import { useFieldContext } from './field';
import { Tag, type TagSize } from './tag';

// The box, focus ring and error ring are TextField's. The padding is 4px all round, the same as the
// gap between tags; the input makes up the rest so its text starts where a TextField's does.
const boxVariants = cv({
  base: 'flex min-w-0 cursor-text flex-wrap items-center gap-1 rounded-control bg-tertiary p-1 text-primary transition-colors',
  variants: {
    size: { sm: 'min-h-control-sm', md: 'min-h-control-md', lg: 'min-h-control-lg' },
    invalid: { true: 'ring-1 ring-error', false: 'focus-within:ring-1 focus-within:ring-focus-ring' },
    disabled: { true: 'cursor-not-allowed opacity-50', false: 'hover:bg-brand-subtle' },
  },
  defaultVariants: { size: 'md', invalid: false, disabled: false },
});

const inputVariants = cv({
  base: 'min-w-16 flex-1 bg-transparent text-label-sm text-primary placeholder:text-tertiary focus:outline-none disabled:cursor-not-allowed',
  variants: { size: { sm: 'h-4 px-1', md: 'h-5 px-2', lg: 'h-6 px-1' } },
  defaultVariants: { size: 'md' },
});

export interface TagInputProps {
  value: readonly string[];
  onValueChange: (value: string[]) => void;
  size?: TagSize;
  /** Shown while there are no tags. */
  placeholder?: string;
  /** Longest single tag. */
  maxLength?: number;
  /** Also ends a tag at a space, for values that never contain one (emails). */
  splitOnSpace?: boolean;
  disabled?: boolean;
  className?: string;
  /** Accessible name for a control outside a Field. */
  'aria-label'?: string;
}

/**
 * A text field whose value is a list of tags. Enter, a comma, a pasted list or leaving the field adds
 * what was typed; Backspace in the empty input takes the last tag away.
 */
export function TagInput({ value, onValueChange, size = 'md', placeholder, maxLength, splitOnSpace = false, disabled, className, 'aria-label': ariaLabel }: TagInputProps) {
  const field = useFieldContext();
  const generatedId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const isDisabled = Boolean(disabled ?? field?.disabled);

  function add(text: string): void {
    const next = [...value];
    for (const part of text.split(splitOnSpace ? /[\s,;]+/ : /[,\r\n]+/)) {
      const tag = part.trim().slice(0, maxLength);
      if (tag && !next.some((existing) => existing.toLowerCase() === tag.toLowerCase())) next.push(tag);
    }
    setDraft('');
    if (next.length !== value.length) onValueChange(next);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === ',' || (event.key === 'Enter' && draft.trim()) || (event.key === ' ' && splitOnSpace)) {
      event.preventDefault();
      add(draft);
    } else if (event.key === 'Backspace' && draft === '' && value.length > 0) {
      event.preventDefault();
      onValueChange(value.slice(0, -1));
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>): void {
    const text = event.clipboardData.getData('text');
    if (!(splitOnSpace ? /[\s,;]/ : /[,\r\n]/).test(text)) return;
    event.preventDefault();
    add(`${draft}${text}`);
  }

  return (
    // The box is only a larger pointer target for the input, which keeps the keyboard and screen-reader role.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer convenience only
    <div
      className={boxVariants({ size, invalid: Boolean(field?.invalid), disabled: isDisabled, className })}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        input.current?.focus();
      }}
    >
      {value.map((tag) => (
        <Tag key={tag} size={size} disabled={isDisabled} removeLabel={`Remove ${tag}`} onRemove={() => {
          onValueChange(value.filter((other) => other !== tag));
          input.current?.focus();
        }}>{tag}</Tag>
      ))}
      <input
        ref={input}
        id={field?.id ?? generatedId}
        type="text"
        value={draft}
        disabled={isDisabled}
        placeholder={value.length === 0 ? placeholder : undefined}
        maxLength={maxLength}
        autoComplete="off"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : field?.labelledBy}
        aria-invalid={field?.invalid || undefined}
        aria-describedby={field?.describedBy}
        className={inputVariants({ size })}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onBlur={() => add(draft)}
      />
    </div>
  );
}
