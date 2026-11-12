import type { ReactNode } from 'react';
import { Toggle as BaseToggle } from '@base-ui/react/toggle';
import { cn } from './cn';
import { cv } from './cv';

// A two-state pressed button (`aria-pressed`). Use it for on/off tools such as
// bold, mute or solo; use `Switch` for settings and `Checkbox` for form values.

const toggleStyles = cv({
  base: 'inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 rounded-control label-xs text-secondary outline-none transition-colors hover:bg-tertiary/60 focus-visible:ring-2 focus-visible:ring-primary data-[pressed]:bg-tertiary data-[pressed]:text-primary data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 motion-reduce:transition-none forced-colors:data-[pressed]:bg-[Highlight] forced-colors:data-[pressed]:text-[HighlightText] forced-colors:data-[disabled]:text-[GrayText]',
  variants: {
    size: {
      sm: 'min-h-6 min-w-6 px-1.5',
      md: 'min-h-8 min-w-8 px-2',
    },
    variant: {
      ghost: '',
      outline: 'border border-primary',
    },
  },
  defaultVariants: { size: 'md', variant: 'ghost' },
});

export interface ToggleProps {
  /** Controlled pressed state; omit for uncontrolled. */
  pressed?: boolean;
  defaultPressed?: boolean;
  onPressedChange?: (pressed: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  variant?: 'ghost' | 'outline';
  /** Accessible name; required when the children are only an icon. */
  'aria-label'?: string;
  title?: string;
  /** Tab order; `-1` keeps it out of the tab sequence when the action has another keyboard route. */
  tabIndex?: number;
  className?: string;
  children: ReactNode;
}

export function Toggle({
  pressed,
  defaultPressed,
  onPressedChange,
  disabled,
  size,
  variant,
  'aria-label': ariaLabel,
  title,
  tabIndex,
  className,
  children,
}: ToggleProps) {
  return (
    <BaseToggle
      pressed={pressed}
      defaultPressed={pressed === undefined ? defaultPressed : undefined}
      onPressedChange={(next) => { onPressedChange?.(next); }}
      disabled={disabled}
      aria-label={ariaLabel}
      title={title}
      tabIndex={tabIndex}
      className={cn(toggleStyles({ size, variant }), className)}
    >
      {children}
    </BaseToggle>
  );
}
