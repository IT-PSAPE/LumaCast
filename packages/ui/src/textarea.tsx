import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type Ref } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { useFieldContext } from './field';

// Same box metrics and focus treatment as `TextField`/`Select` (md: px-3 py-1.5).
// `text-label-sm` carries a 1.1 line-height that is too tight for multiple lines,
// so it is overridden here; autoResize reads the computed value back.
const textareaVariants = cv({
  base: 'block w-full min-w-0 rounded-control bg-tertiary px-3 py-1.5 text-primary text-label-sm leading-[1.4]! transition-colors placeholder:text-tertiary focus:outline-none disabled:cursor-not-allowed disabled:opacity-50',
  variants: {
    invalid: {
      true: 'ring-1 ring-error',
      false: 'hover:bg-brand-subtle focus:ring-1 focus:ring-focus-ring',
    },
    resize: {
      true: 'resize-none overflow-y-hidden',
      false: 'resize-y',
    },
  },
  defaultVariants: { invalid: false, resize: false },
});

export interface TextareaProps {
  value: string;
  onValueChange: (value: string) => void;
  /** `change` fires every keystroke; `blur` keeps a draft and fires on blur only (Enter is a newline). */
  commitOn?: 'blur' | 'change';
  rows?: number;
  /** Grow with content; scrolls once `maxRows` is reached. */
  autoResize?: boolean;
  maxRows?: number;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  maxLength?: number;
  id?: string;
  className?: string;
  ref?: Ref<HTMLTextAreaElement>;
  /** Runs before internal key handling; `preventDefault()` skips the internal handling. */
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  required?: boolean;
  /** Accessible name for a Textarea outside a Field. */
  'aria-label'?: string;
  autoComplete?: string;
  spellCheck?: boolean;
  autoCapitalize?: string;
  /** Runs after the field's own focus handling. */
  onFocus?: (event: FocusEvent<HTMLTextAreaElement>) => void;
  /** Runs after the field's own blur handling (including a deferred commit). */
  onBlur?: (event: FocusEvent<HTMLTextAreaElement>) => void;
}

export function Textarea({
  value,
  onValueChange,
  commitOn = 'change',
  rows = 3,
  autoResize = false,
  maxRows,
  placeholder,
  disabled,
  readOnly,
  maxLength,
  id,
  className,
  ref,
  onKeyDown,
  required,
  'aria-label': ariaLabel,
  autoComplete,
  spellCheck,
  autoCapitalize,
  onFocus,
  onBlur,
}: TextareaProps) {
  const field = useFieldContext();
  const generatedId = useId();
  const controlId = field?.id ?? id ?? generatedId;
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const reverting = useRef(false);
  const element = useRef<HTMLTextAreaElement | null>(null);
  function setElement(node: HTMLTextAreaElement | null) {
    element.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  }
  const deferred = commitOn === 'blur';
  const shown = deferred ? draft : value;

  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  // Collapse to `rows`, then expand to scrollHeight, capped at `maxRows`.
  useLayoutEffect(() => {
    const node = element.current;
    if (!autoResize || !node) return;
    node.style.height = 'auto';
    const style = getComputedStyle(node);
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4;
    const chrome = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const max = maxRows !== undefined ? maxRows * lineHeight + chrome : Infinity;
    node.style.height = `${Math.min(node.scrollHeight, max)}px`;
    node.style.overflowY = node.scrollHeight > max ? 'auto' : 'hidden';
  }, [autoResize, maxRows, rows, shown]);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (deferred && event.key === 'Escape') {
      reverting.current = true;
      setDraft(value);
      event.currentTarget.blur();
    }
  }

  const control = (
      <textarea
        ref={setElement}
        id={controlId}
        required={required ?? field?.required}
        autoComplete={autoComplete}
        spellCheck={spellCheck}
        autoCapitalize={autoCapitalize}
        rows={rows}
        value={shown}
        placeholder={placeholder}
        disabled={disabled ?? field?.disabled}
        readOnly={readOnly}
        maxLength={maxLength}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : field?.labelledBy}
        aria-invalid={field?.invalid || undefined}
        aria-describedby={field?.describedBy}
        className={cn(textareaVariants({ invalid: Boolean(field?.invalid), resize: autoResize }), !autoResize && rows >= 3 && 'min-h-textarea-min', className)}
        onChange={(event) => {
          if (deferred) setDraft(event.target.value);
          else onValueChange(event.target.value);
        }}
        onFocus={(event) => {
          focused.current = true;
          onFocus?.(event);
        }}
        onBlur={(event) => {
          focused.current = false;
          if (deferred) {
            if (reverting.current) reverting.current = false;
            else if (draft !== value) onValueChange(draft);
          }
          onBlur?.(event);
        }}
        onKeyDown={handleKeyDown}
      />
  );
  return control;
}
