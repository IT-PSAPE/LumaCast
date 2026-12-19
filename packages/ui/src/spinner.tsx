import { cv } from './cv';

export interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  /** `current` inherits the surrounding text colour (works inside any button variant). */
  tone?: 'current' | 'brand' | 'neutral';
  /** Accessible name. When absent the spinner is aria-hidden. */
  label?: string;
  className?: string;
}

const spinner = cv({
  base: 'inline-block shrink-0 rounded-full border-solid border-current border-r-transparent motion-safe:animate-spin',
  variants: {
    size: { sm: 'size-icon-sm border-(length:--stroke-hairline)', md: 'size-icon-md border-(length:--stroke-regular)', lg: 'size-icon-lg border-(length:--stroke-regular)' },
    tone: { current: 'text-current', brand: 'text-brand', neutral: 'text-tertiary' },
  },
  defaultVariants: { size: 'lg', tone: 'current' },
});

// Reduced motion: `motion-safe:animate-spin` leaves a static open ring (a C shape).
export function Spinner({ size = 'lg', tone = 'current', label, className }: SpinnerProps) {
  return (
    <span
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={spinner({ size, tone, className })}
    />
  );
}
