import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Checkbox, ScrollArea, cn } from '@lumacast/ui';
import type { StageProps } from '../stage-contract';
import { useLatest, useSize } from './hooks';
import { rowsInView, setRun } from './windowing';

const page = { width: 167, height: 226 };
const gap = { across: 32, down: 16 };
const rowHeight = page.height + 8 + 16 + gap.down;
const mostColumns = 4;
/** Pages passed over while scrolling are not worth drawing. */
const settleDelay = 80;
const keptPictures = 300;

export function PdfPages({ file, edit, locked, onEdit }: StageProps) {
  const [viewport, room] = useSize();
  const scroller = useRef<HTMLDivElement | null>(null);
  const setScroller = useCallback((element: HTMLDivElement | null) => { scroller.current = element; viewport(element); }, [viewport]);
  const count = file.pages ?? 0;
  const columns = Math.max(1, Math.min(mostColumns, Math.floor((room.width + gap.across) / (page.width + gap.across))));
  const rowCount = Math.ceil(count / columns);
  const [scroll, setScroll] = useState(0);
  const { first, last } = rowsInView(scroll, room.height, rowHeight, rowCount);
  const [pictures] = useState(() => new Map<number, string>());
  const out = edit.pagesOut ?? [];
  /** The page Shift-click counts from. */
  const anchor = useRef<number | null>(null);

  // Keep the page being looked at in place when the window narrows and the rows change length.
  const knownColumns = useRef(columns);
  useLayoutEffect(() => {
    const before = knownColumns.current;
    knownColumns.current = columns;
    const element = scroller.current;
    if (!element || before === columns) return;
    element.scrollTop = Math.floor((Math.floor(element.scrollTop / rowHeight) * before) / columns) * rowHeight;
  }, [columns]);

  const latest = useLatest({ out, onEdit });
  const toggle = useCallback((number: number, run: boolean) => {
    const { out: left, onEdit: save } = latest.current;
    const next = setRun(left, run && anchor.current !== null ? anchor.current : number, number, left.includes(number));
    anchor.current = number;
    save({ pagesOut: next.length ? next : undefined });
  }, [latest]);

  const numbers: number[] = [];
  for (let number = first * columns + 1; number <= Math.min(count, last * columns); number++) numbers.push(number);
  const left = new Set(out);
  const width = columns * page.width + (columns - 1) * gap.across;

  return <ScrollArea aria-label={`Pages of ${file.name}`} className="min-h-0 flex-1" viewportRef={setScroller}
    viewportProps={{ onScroll: (event) => setScroll(Math.max(0, Math.floor(event.currentTarget.scrollTop / rowHeight) * rowHeight)) }}>
    <div className="relative mx-auto" style={{ width, height: rowCount * rowHeight + 4 }}>
      {numbers.map((number) => {
        const index = number - 1;
        return <PageTile key={number} id={file.id} number={number} pictures={pictures} kept={!left.has(number)} locked={locked} onToggle={toggle}
          x={(index % columns) * (page.width + gap.across)} y={Math.floor(index / columns) * rowHeight} />;
      })}
    </div>
  </ScrollArea>;
}

interface PageTileProps {
  id: string; number: number; pictures: Map<number, string>; kept: boolean; locked: boolean; x: number; y: number;
  onToggle(number: number, run: boolean): void;
}

const PageTile = memo(function PageTile({ id, number, pictures, kept, locked, x, y, onToggle }: PageTileProps) {
  const [picture, setPicture] = useState(() => pictures.get(number));
  const shift = useRef(false);
  useEffect(() => {
    if (pictures.has(number)) return;
    let current = true;
    const timer = setTimeout(() => {
      window.recast.page(id, number, Math.ceil(page.height * (window.devicePixelRatio || 1))).then((found) => {
        if (!found || !current) return;
        if (pictures.size >= keptPictures) pictures.delete(pictures.keys().next().value!);
        pictures.set(number, found);
        setPicture(found);
      }, () => undefined);
    }, settleDelay);
    return () => { current = false; clearTimeout(timer); };
  }, [id, number, pictures]);

  // The tick reports only that it changed, so whether Shift was down is noted on the way to it.
  return <div className="absolute flex select-none flex-col items-center gap-2" style={{ left: x, top: y, width: page.width }}
    onPointerDownCapture={(event) => { shift.current = event.shiftKey; }} onKeyDownCapture={(event) => { shift.current = event.shiftKey; }}>
    {/* The tick below does the same for the keyboard and for screen readers. */}
    <button type="button" tabIndex={-1} aria-hidden disabled={locked} onClick={(event) => onToggle(number, event.shiftKey)}
      className={cn('flex items-center justify-center transition-opacity', !kept && 'opacity-30')} style={page}>
      {picture ? <img alt="" src={picture} draggable={false} className="max-h-full max-w-full rounded-control" /> : <span className="size-full rounded-control bg-tertiary" />}
    </button>
    <Checkbox checked={kept} disabled={locked} onCheckedChange={() => onToggle(number, shift.current)} label={<><span className="sr-only">Page </span>{number}</>} />
  </div>;
});
