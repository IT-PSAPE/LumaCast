import { useEffect, useId, useRef, useState, type FocusEvent, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { useFieldContext } from './field';

// Box metrics and focus treatment mirror `Select`'s trigger literally (sm: px-2
// py-1, md: px-3 py-1.5, text-label-sm, rounded-control, bg-tertiary, focus token
// ring) so a text field and a select line up in a form row. Horizontal padding
// sits on the box and vertical padding on the input, so composed content
// shares the same metrics. `invalid` draws a persistent 1px `error` ring that
// also replaces the brand ring while focused.
const boxVariants = cv({
  base: 'flex min-w-0 items-center gap-2 rounded-control bg-tertiary text-primary transition-colors',
  variants: {
    size: {
      sm: 'min-h-control-sm text-label-sm px-2',
      md: 'min-h-control-md text-label-sm px-3',
      // Roomier form box: 32px tall, 12px/16px body text (the metrics inspector panels used before the UI-kit move).
      lg: 'min-h-control-lg px-2 text-body-sm',
    },
    invalid: {
      true: 'ring-1 ring-error',
      false: 'focus-within:ring-1 focus-within:ring-focus-ring',
    },
    disabled: {
      true: 'cursor-not-allowed opacity-50',
      false: 'hover:bg-brand-subtle',
    },
  },
  defaultVariants: { size: 'md', invalid: false, disabled: false },
});

const inputVariants = cv({
  base: 'min-w-0 flex-1 bg-transparent text-primary placeholder:text-tertiary focus:outline-none disabled:cursor-not-allowed',
  variants: {
    size: {
      sm: 'py-1',
      md: 'py-1.5',
      lg: 'py-1',
    },
  },
  defaultVariants: { size: 'md' },
});

export interface TextFieldProps {
  value: string;
  onValueChange: (value: string) => void;
  /** `change` fires every keystroke; `blur` keeps a draft and fires on blur/Enter. */
  commitOn?: 'blur' | 'change';
  type?: 'text' | 'search' | 'password' | 'email' | 'url';
  /** `lg`: 32px-tall box with 12px/1.25 text, for dense inspector forms that need the roomier control. */
  size?: 'sm' | 'md' | 'lg';
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  selectOnFocus?: boolean;
  maxLength?: number;
  id?: string;
  className?: string;
  ref?: Ref<HTMLInputElement>;
  /** Runs before internal key handling; `preventDefault()` skips the internal handling. */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  required?: boolean;
  /** Accessible name for a control outside a Field. */
  'aria-label'?: string;
  /** Runs after the field's own blur handling (including a deferred commit). */
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
  autoComplete?: string;
  spellCheck?: boolean;
  autoCapitalize?: string;
  /** Extra attributes for the `<input>` (combobox roles/aria, data-*). The field's own props and handlers win. */
  inputProps?: Omit<InputHTMLAttributes<HTMLInputElement>, keyof TextFieldProps> & { [key: `data-${string}`]: string | undefined };
  /** Content composed inside the control box after the text input. */
  children?: ReactNode;
}

export function TextField({
  value,
  onValueChange,
  commitOn = 'change',
  type = 'text',
  size = 'md',
  placeholder,
  disabled,
  readOnly,
  autoFocus,
  selectOnFocus,
  maxLength,
  id,
  className,
  ref,
  onKeyDown,
  required,
  'aria-label': ariaLabel,
  onBlur,
  autoComplete,
  spellCheck,
  autoCapitalize,
  inputProps,
  children,
}: TextFieldProps) {
  const field = useFieldContext();
  const generatedId = useId();
  const controlId = field?.id ?? id ?? generatedId;
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const reverting = useRef(false);
  const deferred = commitOn === 'blur';

  // Follow external changes while the user is not editing.
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented || !deferred) return;
    if (event.key === 'Enter') {
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      reverting.current = true;
      setDraft(value);
      event.currentTarget.blur();
    }
  }

  const control = (
      <div className={cn(boxVariants({ size, invalid: Boolean(field?.invalid), disabled: Boolean(disabled ?? field?.disabled) }), className)}>
        <input
          {...inputProps}
          ref={ref}
          id={controlId}
          required={required ?? field?.required}
          autoComplete={autoComplete}
          spellCheck={spellCheck}
          autoCapitalize={autoCapitalize}
          type={type}
          value={deferred ? draft : value}
          placeholder={placeholder}
          disabled={disabled ?? field?.disabled}
          readOnly={readOnly}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- autoFocus is an explicit opt-in prop of TextField, off by default
          autoFocus={autoFocus}
          maxLength={maxLength}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabel ? undefined : field?.labelledBy}
          aria-invalid={field?.invalid || undefined}
          aria-describedby={field?.describedBy}
          className={inputVariants({ size })}
          onChange={(event) => {
            if (deferred) setDraft(event.target.value);
            else onValueChange(event.target.value);
          }}
          onFocus={(event) => {
            focused.current = true;
            if (selectOnFocus) event.currentTarget.select();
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
        {children}
      </div>
  );
  return control;
}
