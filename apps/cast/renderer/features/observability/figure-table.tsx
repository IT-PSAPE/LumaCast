import type { ReactNode } from 'react';

/** A plain table: names at the left, figures at the right. */
export function FigureTable({ label, columns, children }: { label: string; columns: readonly [string, ...string[]]; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-container border border-secondary">
      <table aria-label={label} className="w-full table-fixed text-body-sm">
        <thead className="border-b border-secondary text-tertiary">
          <tr>
            {columns.map((column, index) => (
              <th key={column} scope="col" className={index === 0 ? 'w-2/5 px-3 py-1.5 text-left font-normal' : 'px-3 py-1.5 text-right font-normal'}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function FigureRow({ name, note, children }: { name: string; note?: string; children: ReactNode }) {
  return (
    <tr className="border-b border-secondary last:border-b-0">
      <th scope="row" className="px-3 py-1.5 text-left font-normal">
        <span className="block truncate text-primary" title={name}>{name}</span>
        {note ? <span className="block truncate text-tertiary">{note}</span> : null}
      </th>
      {children}
    </tr>
  );
}

export function Figure({ highlight, muted, span, children }: { highlight?: boolean; muted?: boolean; span?: number; children: ReactNode }) {
  return (
    <td colSpan={span} className={`px-3 py-1.5 text-right tabular-nums ${highlight ? 'text-warning' : muted ? 'text-tertiary' : 'text-primary'}`}>{children}</td>
  );
}
