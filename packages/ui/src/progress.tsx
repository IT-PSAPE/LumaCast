import { createContext, useContext, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { Label } from './text';

export interface ProgressProps {
  /** 0..max. `null` or `undefined` renders the indeterminate state. */
  value?: number | null;
  max?: number;
  tone?: 'brand' | 'success' | 'warning' | 'error';
  size?: 'sm' | 'md';
  /** Optional composed Progress.Value readout. */
  children?: ReactNode;
  /** Accessible name. */
  label?: string;
  className?: string;
}

const track = cv({
  base: 'w-full overflow-hidden rounded-hairline bg-tertiary',
  variants: { size: { sm: 'h-1', md: 'h-1.5' } },
  defaultVariants: { size: 'md' },
});

const fill = cv({
  base: 'h-full rounded-hairline',
  variants: {
    tone: { brand: 'bg-brand', success: 'bg-success', warning: 'bg-warning', error: 'bg-error' },
  },
  defaultVariants: { tone: 'brand' },
});

const ProgressValueContext = createContext<{ value: number; max: number } | null>(null);

function defaultFormat(value: number, max: number): string {
  return `${max > 0 ? Math.round((value / max) * 100) : 0}%`;
}

function Value({ format = defaultFormat }: { format?: (value: number, max: number) => string }) {
  const progress = useContext(ProgressValueContext);
  if (!progress) return null;
  return <Label.sm tone="muted" className="shrink-0 tabular-nums">{format(progress.value, progress.max)}</Label.sm>;
}

function Root({
  value,
  max = 100,
  tone = 'brand',
  size = 'md',
  children,
  label,
  className,
}: ProgressProps) {
  const determinate = value != null;
  const clamped = determinate ? Math.min(max, Math.max(0, value)) : 0;
  const fraction = max > 0 ? clamped / max : 0;

  return (
    <div className={cn('flex items-center gap-2', className)}>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={determinate ? clamped : undefined}
        className={track({ size })}
      >
        {determinate ? (
          <div
            className={cn(fill({ tone }), 'origin-left transition-transform duration-(--motion-duration-base) motion-reduce:transition-none')}
            style={{ width: '100%', transform: `scaleX(${fraction})` }}
          />
        ) : (
          // Indeterminate: a pulsing partial bar. `motion-safe:` means reduced motion gets a static bar.
          <div className={cn(fill({ tone }), 'w-1/3 motion-safe:animate-pulse')} />
        )}
      </div>
      {children && determinate ? (
        <ProgressValueContext.Provider value={{ value: clamped, max }}>{children}</ProgressValueContext.Provider>
      ) : null}
    </div>
  );
}

export const Progress = Object.assign(Root, { Value });
