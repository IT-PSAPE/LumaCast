import type { BrushStroke, Mask, MaskShape } from '@lumacast/photo-model';
import { useEffect, useState } from 'react';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { partOf } from '../state/view';
import { BrushRing, Grip, Line } from './parts';
import { useDrag, type DragPoint } from './place';
import { Painting } from './RetouchOverlay';
import { angleTo, edgeLine, ellipse, gap, keep, longerStroke, onEllipse, shift, turned, type Linear, type Radial } from './shapes';
import type { OverlayProps } from './Stage';

type Props = OverlayProps & { maskId: string };
type ShapeProps<S> = OverlayProps & { shape: S; onDraft: (shape: S) => void; onCommit: (shape: S) => void; onCancel: () => void };

/** The handles of the open part of the open mask. For a brush, pressing the photo paints. */
export function MaskOverlay({ maskId, ...props }: Props) {
  const store = useStore();
  const session = useSession();
  const { photo, recipe } = props;
  const mask = recipe.masks.find(({ id }) => id === maskId);
  const at = useFlux((state) => (mask ? partOf(state, mask) : 0));
  if (!mask) return null;
  const change = (next: MaskShape) => (_photo: unknown, now: { masks: Mask[] }) => ({
    masks: now.masks.map((one) =>
      one.id === maskId ? { ...one, parts: one.parts.map((part, i) => (i === at ? { ...part, shape: next } : part)) } : one,
    ),
  });
  const { shape } = mask.parts[at]!;
  const shared = {
    ...props,
    onDraft: (next: MaskShape) => {
      store.set({ showMask: true });
      session.draft(change(next), [photo.id]);
    },
    onCommit: (next: MaskShape) => void session.edit(change(next), [photo.id]),
    onCancel: session.cancelDraft,
  };
  if (shape.type === 'linear') return <LinearHandles {...shared} shape={shape} />;
  if (shape.type === 'radial') return <RadialHandles {...shared} shape={shape} />;
  if (shape.type !== 'brush') return null;
  return (
    <Painter
      {...props}
      onStroke={(stroke) => {
        if (shape.strokes.length >= 200) {
          session.notify({ title: 'This brush has the most strokes it can hold', description: 'Add another brush to go on.' });
          return;
        }
        store.set({ showMask: true });
        void session.edit(change({ ...shape, strokes: [...shape.strokes, stroke] }), [photo.id]);
      }}
    />
  );
}

function Painter({ photo, place, onStroke }: OverlayProps & { onStroke: (stroke: BrushStroke) => void }) {
  const store = useStore();
  const brush = useFlux((state) => state.brush);
  const alt = useHeldAlt();
  const paint = useDrag((start) => {
    const erase = brush.erase !== start.alt;
    let points: [number, number][] = [];
    const add = ({ x, y }: DragPoint) => {
      points = longerStroke(points, place.toImage(x, y), brush.radius, photo, 800);
      store.set({ stroke: { points, radius: brush.radius } });
    };
    add(start);
    return {
      onMove: add,
      onEnd: () => {
        store.set({ stroke: null });
        onStroke({ points, radius: brush.radius, feather: brush.feather, flow: brush.strength, erase });
      },
      onCancel: () => store.set({ stroke: null }),
    };
  });
  return (
    <>
      <div className="absolute inset-0 cursor-none touch-none" onPointerDown={paint} />
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full">
        <Painting place={place} className={brush.erase !== alt ? 'stroke-(--color-white) opacity-35' : 'stroke-error opacity-45'} />
      </svg>
      <BrushRing place={place} radius={brush.radius} feather={brush.feather} erase={brush.erase !== alt} />
    </>
  );
}

/** Full effect behind the solid line, none past the dashed one. */
function LinearHandles({ photo, place, shape, onDraft, onCommit, onCancel }: ShapeProps<Linear>) {
  const middle: [number, number] = [(shape.from[0] + shape.to[0]) / 2, (shape.from[1] + shape.to[1]) / 2];
  const move = (end: 'from' | 'to' | 'both', by: readonly [number, number]): Linear => ({
    ...shape,
    ...(end === 'to' ? {} : { from: shift(shape.from, by) }),
    ...(end === 'from' ? {} : { to: shift(shape.to, by) }),
  });
  const useEnd = (end: 'from' | 'to' | 'both') =>
    useDrag((start) => {
      const from = place.toImage(start.x, start.y);
      let now = shape;
      return {
        onMove: ({ x, y }) => {
          const to = place.toImage(x, y);
          const next = move(end, [to[0] - from[0], to[1] - from[1]]);
          // Two ends in one place have no direction.
          if (gap(next.from, next.to, photo) > 0.005) onDraft((now = next));
        },
        onEnd: (_point, moved) => {
          if (moved) onCommit(now);
        },
        onCancel,
      };
    });
  const from = useEnd('from');
  const to = useEnd('to');
  const both = useEnd('both');
  const nudge = (end: 'from' | 'to' | 'both') => (dx: number, dy: number) => {
    const zero = place.toImage(0, 0);
    const at = place.toImage(dx, dy);
    onCommit(move(end, [at[0] - zero[0], at[1] - zero[1]]));
  };
  return (
    <>
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full">
        <Line place={place} points={edgeLine(shape, shape.from, photo)} />
        <Line place={place} points={edgeLine(shape, middle, photo)} quiet />
        <Line place={place} points={edgeLine(shape, shape.to, photo)} dashed />
      </svg>
      <Grip at={shape.from} place={place} label="Full effect" onPointerDown={from} onNudge={nudge('from')} />
      <Grip at={shape.to} place={place} label="No effect" onPointerDown={to} onNudge={nudge('to')} />
      <Grip at={middle} place={place} label="Move" selected onPointerDown={both} onNudge={nudge('both')} />
    </>
  );
}

const SIDES = [
  [1, 0, 'Right edge'],
  [-1, 0, 'Left edge'],
  [0, 1, 'Bottom edge'],
  [0, -1, 'Top edge'],
] as const;

function RadialHandles({ photo, place, shape, onDraft, onCommit, onCancel }: ShapeProps<Radial>) {
  const small = 0.005;
  const limit = (radius: number) => Math.max(small, Math.min(2, radius));
  const follow = (read: (at: [number, number], start: [number, number], shift: boolean) => Radial) => (start: DragPoint) => {
    const from = place.toImage(start.x, start.y);
    let now = shape;
    return {
      onMove: ({ x, y, shift: held }: DragPoint) => onDraft((now = read(place.toImage(x, y), from, held))),
      onEnd: (_point: DragPoint, moved: boolean) => {
        if (moved) onCommit(now);
      },
      onCancel,
    };
  };
  const center = useDrag(follow((at, from) => ({ ...shape, center: shift(shape.center, [at[0] - from[0], at[1] - from[1]]) })));
  const turn = useDrag(follow((at) => ({ ...shape, angle: turned(angleTo(shape, at, photo) + 90) })));
  // Shift keeps the shape while it grows.
  const wide = useDrag(
    follow((at, _from, held) => {
      const radiusX = limit(gap(at, shape.center, photo));
      return { ...shape, radiusX, ...(held ? { radiusY: limit((shape.radiusY * radiusX) / shape.radiusX) } : {}) };
    }),
  );
  const tall = useDrag(
    follow((at, _from, held) => {
      const radiusY = limit(gap(at, shape.center, photo));
      return { ...shape, radiusY, ...(held ? { radiusX: limit((shape.radiusX * radiusY) / shape.radiusY) } : {}) };
    }),
  );
  const inner = 1 - shape.feather / 100;
  const share = (pixels: number) => pixels / place.length(1);
  // The grip for turning keeps its distance from the ellipse, whatever the size.
  const knob = onEllipse(shape, photo, 0, -(1 + share(26) / shape.radiusY));
  return (
    <>
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full">
        <Line place={place} points={[onEllipse(shape, photo, 0, -1), knob]} quiet />
        <Line place={place} points={ellipse(shape, photo)} closed />
        {inner > 0.03 && inner < 0.97 ? <Line place={place} points={ellipse(shape, photo, inner)} closed dashed quiet /> : null}
      </svg>
      {SIDES.map(([x, y, label]) => (
        <Grip
          key={label}
          at={onEllipse(shape, photo, x, y)}
          place={place}
          label={label}
          onPointerDown={x ? wide : tall}
          onNudge={(dx, dy) => {
            const by = share(x ? dx * x : dy * y);
            onCommit({ ...shape, ...(x ? { radiusX: limit(shape.radiusX + by) } : { radiusY: limit(shape.radiusY + by) }) });
          }}
        />
      ))}
      <Grip
        at={knob}
        place={place}
        label="Turn"
        cursor="cursor-grab active:cursor-grabbing"
        onPointerDown={turn}
        onNudge={(dx, dy) => onCommit({ ...shape, angle: turned(shape.angle + dx + dy) })}
      />
      <Grip
        at={keep(shape.center)}
        place={place}
        label="Move"
        selected
        onPointerDown={center}
        onNudge={(dx, dy) => {
          const zero = place.toImage(0, 0);
          const at = place.toImage(dx, dy);
          onCommit({ ...shape, center: shift(shape.center, [at[0] - zero[0], at[1] - zero[1]]) });
        }}
      />
    </>
  );
}

function useHeldAlt(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const change = (event: KeyboardEvent) => setHeld(event.altKey);
    const end = () => setHeld(false);
    window.addEventListener('keydown', change);
    window.addEventListener('keyup', change);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('keydown', change);
      window.removeEventListener('keyup', change);
      window.removeEventListener('blur', end);
    };
  }, []);
  return held;
}
