import type { InputHTMLAttributes, Ref } from 'react';
import { cn } from './cn';
import { cv } from './cv';

// The bare styled <input>: same box metrics as TextField/Select, no label,
// hint or icon slots. Use it for inline edits (rename-in-place) and compact
// toolbars; use `TextField` for form fields. Callers must supply an accessible
// name (`aria-label`, or an external <label htmlFor>).

const inputStyles = cv({
  base: 'min-w-0 rounded-control bg-tertiary text-primary label-xs transition-colors placeholder:text-tertiary hover:bg-brand/10 focus:outline-none focus:ring-1 focus:ring-brand disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-tertiary motion-reduce:transition-none',
  variants: {
    size: { sm: 'px-2 py-1', md: 'px-3 py-1.5' },
    invalid: { true: 'ring-1 ring-error focus:ring-error', false: '' },
  },
  defaultVariants: { size: 'md', invalid: false },
});

// `bare` drops every visual (background, padding, hover tint, focus ring, radius): the
// caller supplies them all. It keeps the shared a11y wiring and disabled cursor.
const bareStyles = 'min-w-0 bg-transparent text-primary placeholder:text-tertiary focus:outline-none disabled:cursor-not-allowed disabled:opacity-50';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  size?: 'sm' | 'md';
  /** Unstyled variant for inline edits that bring their own box; no background, padding or focus ring. */
  variant?: 'default' | 'bare';
  invalid?: boolean;
  ref?: Ref<HTMLInputElement>;
}

export function Input({ size, invalid, variant = 'default', className, ref, ...rest }: InputProps) {
  return (
    <input
      ref={ref}
      aria-invalid={invalid ? true : undefined}
      className={cn(variant === 'bare' ? bareStyles : inputStyles({ size, invalid: Boolean(invalid) }), className)}
      {...rest}
    />
  );
}
