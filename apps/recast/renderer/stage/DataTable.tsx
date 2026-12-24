import { useEffect, useMemo, useState } from 'react';
import { Checkbox, ScrollArea, Spinner, cn } from '@lumacast/ui';
import type { TablePreview } from '../../shared/api';
import type { StageProps } from '../stage-contract';
import { useSize } from './hooks';
import { columnWidths, columnsInView, rowsInView, setRun } from './windowing';

const headerHeight = 40;
const rowHeight = 44;

export function DataTable({ file, edit, locked, onEdit }: StageProps) {
  const [table, setTable] = useState<TablePreview | null>();
  const [viewport, room] = useSize();
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  useEffect(() => {
    let current = true;
    window.recast.table(file.id).then((found) => { if (current) setTable(found); }, () => { if (current) setTable(null); });
    return () => { current = false; };
  }, [file.id]);

  const withHeader = edit.headerRow !== false;
  const { columns, rows } = useMemo(() => {
    const names = table?.columns ?? [];
    const cells = table?.rows ?? [];
    return withHeader ? { columns: names, rows: cells }
      : { columns: names.map(({ numeric }, index) => ({ name: `Column ${index + 1}`, numeric })), rows: [names.map(({ name }) => name), ...cells] };
  }, [table, withHeader]);
  const widths = useMemo(() => columnWidths(columns, rows, room.width), [columns, rows, room.width]);
  const edges = useMemo(() => widths.reduce<number[]>((list, width) => [...list, list[list.length - 1]! + width], [0]), [widths]);
  const total = edges[edges.length - 1]!;
  const { first, last } = rowsInView(scroll.top, room.height, rowHeight, rows.length, 3);
  const across = columnsInView(edges, scroll.left, room.width);
  const shown = columns.slice(across.first, across.last).map((column, index) => ({ ...column, index: across.first + index }));
  const out = edit.columnsOut ?? [];
  const toggle = (index: number, keep: boolean) => {
    const next = setRun(out, index, index, keep);
    onEdit({ columnsOut: next.length ? next : undefined });
  };
  const cell = (index: number, numeric: boolean) => ({
    className: cn('absolute flex h-full items-center pr-8', numeric && 'justify-end'),
    style: { left: edges[index], width: widths[index] },
  });

  if (table === undefined) return <div className="flex min-h-0 flex-1 items-center justify-center"><Spinner tone="neutral" /></div>;
  return <ScrollArea aria-label={`Rows of ${file.name}`} orientation="both" className="min-h-0 flex-1" viewportRef={viewport}
    viewportProps={{ onScroll: ({ currentTarget: { scrollTop, scrollLeft } }) => setScroll((known) => {
      // Within one row nothing new comes into view.
      const top = Math.floor(scrollTop / rowHeight) * rowHeight;
      return known.top === top && known.left === scrollLeft ? known : { top, left: scrollLeft };
    }) }}>
    <div role="table" aria-label={file.name} aria-rowcount={(file.rows ?? table?.rowCount ?? rows.length) + 1} aria-colcount={columns.length} className="relative"
      style={{ width: total, height: headerHeight + rows.length * rowHeight }}>
      <div role="row" aria-rowindex={1} className="sticky top-0 z-10 bg-primary" style={{ height: headerHeight }}>
        {shown.map(({ name, numeric, index }) => <div key={index} role="columnheader" aria-colindex={index + 1} {...cell(index, numeric)}>
          <Checkbox className="min-w-0" checked={!out.includes(index)} disabled={locked} onCheckedChange={(keep) => toggle(index, keep)}
            label={<span className="block truncate">{name || `Column ${index + 1}`}</span>} />
        </div>)}
      </div>
      {rows.slice(first, last).map((row, offset) => <div key={first + offset} role="row" aria-rowindex={first + offset + 2} className="absolute inset-x-0"
        style={{ top: headerHeight + (first + offset) * rowHeight, height: rowHeight }}>
        {shown.map(({ numeric, index }) => <div key={index} role="cell" aria-colindex={index + 1} {...cell(index, numeric)}>
          <span className={cn('truncate text-body-md text-primary', numeric && 'tabular-nums', out.includes(index) && 'opacity-30')}>{row[index]}</span>
        </div>)}
      </div>)}
    </div>
  </ScrollArea>;
}
