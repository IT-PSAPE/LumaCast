import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { Field, useFieldIds, type FieldLabelPlacement } from './field';

// Built on a plain text input rather than Base UI's NumberField: Base UI fires
// `onValueChange` on every keystroke and clamps while typing, which cannot
// express commit-on-blur. A text input with `inputMode="decimal"` also avoids
// native number-input quirks (scroll-wheel edits, locale, 'e' characters).

// Box metrics match Select's trigger: sm = px-2 py-1, md = px-3 py-1.5, label-xs.
const boxVariants = cv({
  base: 'flex min-w-0 items-center gap-1.5 rounded-control bg-tertiary text-primary transition-colors focus-within:ring-1 focus-within:ring-brand',
  variants: {
    size: {
      sm: 'label-xs px-2 py-1',
      md: 'label-xs px-3 py-1.5',
      // Roomier form box: 32px tall, 12px/1.25 text (the metrics inspector panels used before the UI-kit move).
      lg: 'min-h-8 px-2 py-1 text-sm',
    },
  },
  defaultVariants: { size: 'md' },
});

const inputText = { sm: 'label-xs', md: 'label-xs', lg: 'text-sm' } as const;

function clamp(value: number, min?: number, max?: number): number {
  let next = value;
  if (min !== undefined) next = Math.max(min, next);
  if (max !== undefined) next = Math.min(max, next);
  return next;
}

function format(value: number, precision?: number): string {
  if (!Number.isFinite(value)) return '';
  if (precision !== undefined) return value.toFixed(precision);
  return String(Math.round(value * 1e6) / 1e6);
}

function parse(draft: string): number | undefined {
  if (draft.trim() === '') return undefined;
  const parsed = Number(draft);
  return Number.isFinite(parsed) ? parsed : undefined;
}

interface NumberFieldBaseProps {
  /** `blur` (default): commit on blur/Enter. `change`: commit on every valid keystroke. */
  commitOn?: 'blur' | 'change';
  min?: number;
  max?: number;
  step?: number;
  /** Step used with Shift+Arrow. Defaults to `step * 10`. */
  largeStep?: number;
  /** Decimal places to display. */
  precision?: number;
  /** Unit shown inside the field, e.g. `px`, `kb/s`. */
  suffix?: string;
  icon?: ReactNode;
  /** `lg`: 32px-tall box with 12px/1.25 text, for dense inspector forms that need the roomier control. */
  size?: 'sm' | 'md' | 'lg';
  label?: string;
  labelPlacement?: FieldLabelPlacement;
  error?: string;
  hint?: string;
  disabled?: boolean;
  readOnly?: boolean;
  id?: string;
  className?: string;
  placeholder?: string;
  ref?: Ref<HTMLInputElement>;
  /** Runs before internal key handling; `preventDefault()` skips the internal handling. */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  required?: boolean;
  autoComplete?: string;
  /** Do not clamp to `min`/`max` on commit or stepping; the bounds stay advertised to assistive tech. */
  allowOutOfRange?: boolean;
  /** Accessible name for fields with no visible `label`. */
  'aria-label'?: string;
  onBlur?: () => void;
}

/** Default mode: `value` is a number and edits commit (clamped) as numbers. */
export interface NumberFieldProps extends NumberFieldBaseProps {
  raw?: false;
  value: number;
  onValueChange: (value: number) => void;
}

/**
 * Raw-string mode: `value`/`onChange` carry the TEXT as typed (every keystroke,
 * unparsed, never reformatted), so the caller owns validation and partial input
 * such as "", "-" or "1." survives. Arrow/Page/Home/End still step numerically
 * and report the stepped number as text.
 */
export interface NumberFieldRawProps extends NumberFieldBaseProps {
  raw: true;
  value: string;
  onChange: (text: string) => void;
}

export function NumberField(props: NumberFieldProps | NumberFieldRawProps) {
  if (props.raw === true) return <RawNumberField {...props} />;
  return <CommittedNumberField {...props} />;
}

function RawNumberField({
  value,
  onChange,
  min,
  max,
  step = 1,
  largeStep,
  precision,
  suffix,
  icon,
  size = 'md',
  label,
  labelPlacement,
  error,
  hint,
  disabled,
  readOnly,
  id,
  className,
  placeholder,
  ref,
  onKeyDown,
  required,
  autoComplete,
  allowOutOfRange = false,
  'aria-label': ariaLabel,
  onBlur,
}: NumberFieldRawProps) {
  const ids = useFieldIds(id, { error, hint });
  const bound = (n: number) => (allowOutOfRange ? n : clamp(n, min, max));
  const stepTo = (next: number) => { onChange(format(bound(next), precision)); };

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented || readOnly) return;
    const base = parse(value) ?? 0;
    const large = largeStep ?? step * 10;
    if (event.key === 'Enter') {
      event.currentTarget.blur();
    } else if (event.key === 'Home' && min !== undefined) {
      event.preventDefault();
      stepTo(min);
    } else if (event.key === 'End' && max !== undefined) {
      event.preventDefault();
      stepTo(max);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      stepTo(base + (event.key === 'PageUp' ? large : -large));
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      stepTo(base + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? large : step));
    }
  }

  const parsed = parse(value);
  return (
    <Field label={label} labelPlacement={labelPlacement} htmlFor={ids.id} error={error} hint={hint} required={required} disabled={disabled}>
      <div className={cn(boxVariants({ size }), disabled && 'opacity-50', error && 'ring-1 ring-error', className)}>
        {icon ? <span className="flex shrink-0 items-center text-tertiary">{icon}</span> : null}
        <input
          ref={ref}
          id={ids.id}
          type="text"
          inputMode="decimal"
          role="spinbutton"
          aria-label={ariaLabel}
          aria-valuenow={parsed}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuetext={suffix && parsed !== undefined ? `${value} ${suffix}` : undefined}
          required={required}
          autoComplete={autoComplete}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          readOnly={readOnly}
          aria-invalid={error ? true : undefined}
          aria-describedby={ids.describedBy}
          onChange={(event) => { onChange(event.target.value); }}
          onBlur={onBlur}
          onKeyDown={handleKeyDown}
          className={cn(inputText[size], 'w-full min-w-0 flex-1 bg-transparent text-primary outline-none disabled:cursor-not-allowed')}
        />
        {suffix ? <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">{suffix}</span> : null}
      </div>
    </Field>
  );
}

function CommittedNumberField({
  value,
  onValueChange,
  commitOn = 'blur',
  min,
  max,
  step = 1,
  largeStep,
  precision,
  suffix,
  icon,
  size = 'md',
  label,
  labelPlacement,
  error,
  hint,
  disabled,
  readOnly,
  id,
  className,
  placeholder,
  ref,
  onKeyDown,
  required,
  autoComplete,
  allowOutOfRange = false,
  'aria-label': ariaLabel,
  onBlur,
}: NumberFieldProps) {
  const ids = useFieldIds(id, { error, hint });
  const [draft, setDraft] = useState(() => format(value, precision));
  const focused = useRef(false);
  const skipBlurCommit = useRef(false);

  useEffect(() => {
    if (!focused.current) setDraft(format(value, precision));
  }, [value, precision]);

  const bound = (n: number) => (allowOutOfRange ? n : clamp(n, min, max));

  function commit(next: number) {
    const clamped = bound(next);
    setDraft(format(clamped, precision));
    if (clamped !== value) onValueChange(clamped);
  }

  function handleChange(text: string) {
    setDraft(text);
    if (commitOn !== 'change') return;
    const parsed = parse(text);
    if (parsed === undefined) return;
    const clamped = bound(parsed);
    if (clamped !== value) onValueChange(clamped);
  }

  function handleBlur() {
    focused.current = false;
    if (skipBlurCommit.current) {
      skipBlurCommit.current = false;
      setDraft(format(value, precision));
      onBlur?.();
      return;
    }
    const parsed = parse(draft);
    if (parsed === undefined) setDraft(format(value, precision));
    else commit(parsed);
    onBlur?.();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented || readOnly) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      skipBlurCommit.current = true;
      setDraft(format(value, precision));
      event.currentTarget.blur();
    } else if (event.key === 'Home' && min !== undefined) {
      event.preventDefault();
      commit(min);
    } else if (event.key === 'End' && max !== undefined) {
      event.preventDefault();
      commit(max);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      const base = parse(draft) ?? value;
      const amount = largeStep ?? step * 10;
      commit(base + (event.key === 'PageUp' ? amount : -amount));
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const base = parse(draft) ?? value;
      const amount = event.shiftKey ? (largeStep ?? step * 10) : step;
      commit(base + (event.key === 'ArrowUp' ? amount : -amount));
    }
  }

  return (
    <Field label={label} labelPlacement={labelPlacement} htmlFor={ids.id} error={error} hint={hint} required={required} disabled={disabled}>
      <div className={cn(boxVariants({ size }), disabled && 'opacity-50', error && 'ring-1 ring-error', className)}>
        {icon ? <span className="flex shrink-0 items-center text-tertiary">{icon}</span> : null}
        <input
          ref={ref}
          id={ids.id}
          type="text"
          inputMode="decimal"
          role="spinbutton"
          aria-label={ariaLabel}
          aria-valuenow={parse(draft) === undefined ? undefined : value}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuetext={suffix ? `${format(value, precision)} ${suffix}` : undefined}
          required={required}
          autoComplete={autoComplete}
          value={draft}
          placeholder={placeholder}
          disabled={disabled}
          readOnly={readOnly}
          aria-invalid={error ? true : undefined}
          aria-describedby={ids.describedBy}
          onFocus={() => {
            focused.current = true;
          }}
          onChange={(event) => handleChange(event.target.value)}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
          className={cn(inputText[size], 'w-full min-w-0 flex-1 bg-transparent text-primary outline-none disabled:cursor-not-allowed')}
        />
        {suffix ? <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">{suffix}</span> : null}
      </div>
    </Field>
  );
}
