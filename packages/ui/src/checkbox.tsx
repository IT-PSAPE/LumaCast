import { Check, Minus } from './icons';
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import type { ReactNode } from 'react';
import { cn } from './cn';

export interface CheckboxProps {
  checked: boolean;
  /** Some but not all of what this box stands for is ticked: shows a dash. Clicking it calls `onCheckedChange` with `checked`'s opposite. */
  indeterminate?: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: ReactNode;
  /** Visually hide `label` (it still names the checkbox). For compact selection boxes. */
  hideLabel?: boolean;
  /** Accessible name when there is no `label` text. */
  'aria-label'?: string;
  /** Id of visible text that names this checkbox. */
  'aria-labelledby'?: string;
  disabled?: boolean;
  className?: string;
  /** Pass-through `data-*` attributes, set on the box. */
  [attr: `data-${string}`]: string | number | boolean | undefined;
}

// Wrapping the root in a native `<label>` gives the hidden input Base UI
// renders beside the box a click target for free (the same trick a native
// `<input type="checkbox">` relies on). Base UI's own `Checkbox.Root` detects
// that wrapping `<label>` and derives its accessible name from the label's
// text content automatically, so the visible `<span>{label}</span>` below is
// already enough — an explicit `aria-label` here would double up with that
// derived name (both get concatenated into the accessible name).
export function Checkbox({ checked, indeterminate = false, onCheckedChange, label, hideLabel = false, 'aria-label': ariaLabel, 'aria-labelledby': ariaLabelledby, disabled, className, ...rest }: CheckboxProps) {
  const dataAttrs = Object.fromEntries(Object.entries(rest).filter(([key]) => key.startsWith('data-')));
  return (
    <label
      className={cn(
        'inline-flex items-center gap-1.5 text-label-sm text-secondary',
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        className,
      )}
    >
      <BaseCheckbox.Root
        checked={checked}
        indeterminate={indeterminate}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledby}
        {...dataAttrs}
        className="flex size-4 shrink-0 items-center justify-center rounded-control border border-primary bg-tertiary text-transparent transition-colors data-[checked]:border-brand data-[checked]:bg-brand-solid data-[checked]:text-on-solid data-[indeterminate]:border-brand data-[indeterminate]:bg-brand-solid data-[indeterminate]:text-on-solid data-disabled:cursor-not-allowed"
      >
        <BaseCheckbox.Indicator keepMounted={false} className="flex items-center justify-center">
          {indeterminate
            ? <Minus aria-hidden="true" weight="bold" className="size-icon-sm" />
            : <Check aria-hidden="true" weight="bold" className="size-icon-sm" />}
        </BaseCheckbox.Indicator>
      </BaseCheckbox.Root>
      {label ? <span className={hideLabel ? 'sr-only' : 'min-w-0 flex-1'}>{label}</span> : null}
    </label>
  );
}
