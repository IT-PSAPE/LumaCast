import type { InputHTMLAttributes, Ref } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { useFieldContext } from './field';

// The bare styled <input>: no label, hint or icon slots. Use it for inline
// edits and compact toolbars; use `TextField` for form fields.

const inputStyles = cv({
  base: 'min-w-0 rounded-control bg-tertiary text-primary text-label-sm transition-colors placeholder:text-tertiary hover:bg-brand-subtle focus:outline-none focus:ring-1 focus:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-tertiary motion-reduce:transition-none',
  variants: {
    size: { sm: 'h-control-sm px-2', md: 'h-control-md px-3', lg: 'min-h-control-lg px-2 py-1' },
    invalid: { true: 'ring-1 ring-error focus:ring-error', false: '' },
  },
  defaultVariants: { size: 'md', invalid: false },
});

// `chrome="none"` drops every visual (background, padding, hover tint, focus ring, radius): the
// caller supplies them all. It keeps the shared a11y wiring and disabled cursor.
const bareStyles = 'min-w-0 bg-transparent text-primary placeholder:text-tertiary focus:outline-none disabled:cursor-not-allowed disabled:opacity-50';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  size?: 'sm' | 'md' | 'lg';
  /** Unstyled variant for inline edits that bring their own box; no background, padding or focus ring. */
  chrome?: 'default' | 'none';
  invalid?: boolean;
  ref?: Ref<HTMLInputElement>;
}

export function Input({ size, invalid, chrome = 'default', className, ref, ...rest }: InputProps) {
  const field = useFieldContext();
  return (
    <input
      ref={ref}
      {...rest}
      id={rest.id ?? field?.id}
      disabled={rest.disabled ?? field?.disabled}
      required={rest.required ?? field?.required}
      aria-labelledby={rest['aria-labelledby'] ?? field?.labelledBy}
      aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
      aria-invalid={invalid || field?.invalid ? true : undefined}
      className={cn(chrome === 'none' ? bareStyles : inputStyles({ size, invalid: Boolean(invalid || field?.invalid) }), className)}
    />
  );
}
