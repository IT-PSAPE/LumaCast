import type { ReactNode } from 'react';

export function Stat({ label, value, highlight }: { label: string; value: ReactNode; highlight?: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 text-body-sm">
      <dt className="truncate text-tertiary" title={label}>{label}</dt>
      <dd className={`shrink-0 text-right tabular-nums ${highlight ? 'text-warning' : 'text-primary'}`}>{value}</dd>
    </div>
  );
}

/** Two columns, and three where there is room. Room is that of the page, not of the window. */
export function StatGrid({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-8 gap-y-1.5 @3xl/observability:grid-cols-3">{children}</dl>;
}
