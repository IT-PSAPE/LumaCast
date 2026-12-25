import type { Point } from '@lumacast/photo-model';
import { cn } from '@lumacast/ui';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { Place } from './place';

// What the tools on the stage draw with: white lines with a dark edge, so they show on any photo.

const lineOf = (points: readonly Point[], place: Place, closed: boolean) =>
  points
    .map((point, i) => {
      const [x, y] = place.toStage(point);
      return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join('') + (closed ? 'Z' : '');

export function Line({
  points,
  place,
  closed = false,
  dashed = false,
  quiet = false,
}: {
  points: readonly Point[];
  place: Place;
  closed?: boolean;
  dashed?: boolean;
  quiet?: boolean;
}) {
  const d = lineOf(points, place, closed);
  return (
    <g aria-hidden="true" className={cn('pointer-events-none fill-none', quiet && 'opacity-60')}>
      <path d={d} strokeWidth={3} className="stroke-(--color-black) opacity-45" />
      <path d={d} strokeWidth={1.25} strokeDasharray={dashed ? '4 4' : undefined} className="stroke-(--color-white)" />
    </g>
  );
}

/** The whole width of a stroke, as one soft shape. */
export function Stroke({
  points,
  radius,
  place,
  className,
}: {
  points: readonly Point[];
  radius: number;
  place: Place;
  className: string;
}) {
  const path = points.length === 1 ? [points[0]!, points[0]!] : points;
  return (
    <path
      aria-hidden="true"
      d={lineOf(path, place, false)}
      strokeWidth={place.length(radius) * 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('pointer-events-none fill-none', className)}
    />
  );
}

const ARROWS: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** A round grip at a place on the photo. The arrow keys move it, in screen pixels. */
export function Grip({
  at,
  place,
  label,
  selected = false,
  cursor = 'cursor-move',
  onPointerDown,
  onNudge,
  onSelect,
  children,
}: {
  at: Point;
  place: Place;
  label: string;
  selected?: boolean;
  cursor?: string;
  children?: ReactNode;
  onPointerDown?: (event: PointerEvent<Element>) => void;
  onNudge?: (dx: number, dy: number) => void;
  onSelect?: () => void;
}) {
  const [x, y] = place.toStage(at);
  function key(event: KeyboardEvent) {
    const by = ARROWS[event.key];
    if (by && onNudge) {
      const step = event.shiftKey ? 10 : 1;
      onNudge(by[0] * step, by[1] * step);
    } else if (onSelect && (event.key === 'Enter' || event.key === ' ')) onSelect();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={onSelect ? selected : undefined}
      data-own-keys={onNudge ? '' : undefined}
      onPointerDown={onPointerDown}
      onKeyDown={key}
      className={cn('group/grip absolute flex size-6 -translate-1/2 touch-none items-center justify-center outline-none', cursor)}
      style={{ left: x, top: y }}
    >
      {children ?? (
        <span
          className={cn(
            'size-3 rounded-full border-2 shadow-[0_0_0_1px_rgb(0_0_0/0.55)] group-focus-visible/grip:ring-2 group-focus-visible/grip:ring-focus-ring',
            selected ? 'border-(--color-white) bg-brand-solid' : 'border-(--color-black)/60 bg-(--color-white)',
          )}
        />
      )}
    </button>
  );
}

/** The brush under the pointer: its size, and inside it where the soft edge begins. */
export function BrushRing({ place, radius, feather, erase = false }: { place: Place; radius: number; feather: number; erase?: boolean }) {
  const ring = useRef<SVGSVGElement>(null);
  const [over, setOver] = useState(false);
  useEffect(() => {
    const stage = ring.current?.closest('[data-stage]');
    if (!stage) return;
    const move = (event: Event) => {
      if (!(event instanceof globalThis.PointerEvent) || !ring.current) return;
      const rect = stage.getBoundingClientRect();
      ring.current.style.transform = `translate(${event.clientX - rect.left}px, ${event.clientY - rect.top}px)`;
      setOver(!(event.target instanceof Element && event.target.closest('button')));
    };
    const leave = () => setOver(false);
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerleave', leave);
    return () => {
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerleave', leave);
    };
  }, []);
  const size = Math.max(2, place.length(radius));
  const inner = size * (1 - feather / 100);
  return (
    <svg
      ref={ring}
      aria-hidden="true"
      className={cn('pointer-events-none absolute left-0 top-0 size-px overflow-visible fill-none', !over && 'invisible')}
    >
      <circle r={size} strokeWidth={3} className="stroke-(--color-black) opacity-45" />
      <circle r={size} strokeWidth={1.25} className="stroke-(--color-white)" />
      {inner > 2 && inner < size - 2 ? (
        <circle r={inner} strokeWidth={1} strokeDasharray="3 3" className="stroke-(--color-white) opacity-70" />
      ) : null}
      <path d={erase ? 'M-4,0H4' : 'M-4,0H4M0,-4V4'} strokeWidth={1.25} className="stroke-(--color-white)" />
    </svg>
  );
}
