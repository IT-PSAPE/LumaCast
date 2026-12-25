import type { Spot } from '@lumacast/photo-model';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { BrushRing, Grip, Line, Stroke } from './parts';
import { useDrag, type DragPoint } from './place';
import { longerStroke, shift } from './shapes';
import type { OverlayProps } from './Stage';

/** Click a blemish or paint over it. A dot marks each repair; the open one also shows where its pixels come from. */
export function RetouchOverlay({ photo, recipe, place }: OverlayProps) {
  const store = useStore();
  const session = useSession();
  const brush = useFlux((state) => state.brush);
  const chosen = useFlux((state) => state.spot);
  const open = recipe.spots.find(({ id }) => id === chosen);
  const ids = [photo.id];
  const spotsWith = (spot: Spot) => (_photo: unknown, now: { spots: Spot[] }) => ({
    spots: now.spots.some(({ id }) => id === spot.id) ? now.spots.map((one) => (one.id === spot.id ? spot : one)) : [...now.spots, spot],
  });

  const paint = useDrag((start) => {
    if (recipe.spots.length >= 300) {
      session.notify({ title: 'This photo has the most repairs it can hold', description: 'Remove one to add another.' });
      return null;
    }
    let spot: Spot = {
      id: crypto.randomUUID(),
      mode: brush.mode,
      points: [],
      radius: brush.radius,
      feather: brush.feather,
      opacity: brush.strength,
      source: null,
    };
    const add = ({ x, y }: DragPoint) => {
      const points = longerStroke(spot.points, place.toImage(x, y), spot.radius, photo, 400);
      if (points !== spot.points) {
        spot = { ...spot, points };
        store.set({ stroke: { points, radius: spot.radius } });
      }
    };
    store.set({ spot: null });
    add(start);
    return {
      onMove: add,
      onEnd: () => {
        store.set({ stroke: null });
        // The engine looks for a good source while drawing, and the library saves the one it finds.
        void session.edit(spotsWith(spot), ids).then(() => {
          if (store.get().active === photo.id) store.set({ spot: spot.id });
        });
      },
      onCancel: () => store.set({ stroke: null }),
    };
  });

  /** Moves the repair, or only the place it copies from. */
  const useMove = (part: 'spot' | 'source') =>
    useDrag((start, event) => {
      const id = event.currentTarget.getAttribute('data-spot') ?? event.currentTarget.closest('[data-spot]')?.getAttribute('data-spot');
      const spot = recipe.spots.find((one) => one.id === id);
      if (!spot) return null;
      store.set({ spot: spot.id });
      const from = place.toImage(start.x, start.y);
      let now = spot;
      return {
        onMove: ({ x, y }) => {
          now = moved({ ...spot, source: part === 'source' ? sourceOf(spot) : spot.source }, part, place.toImage(x, y), from);
          session.draft(spotsWith(now), ids);
        },
        onEnd: (_point, went) => {
          if (went) void session.edit(spotsWith(now), ids);
        },
        onCancel: session.cancelDraft,
      };
    });
  const moveSpot = useMove('spot');
  const moveSource = useMove('source');
  const nudge = (spot: Spot, part: 'spot' | 'source') => (dx: number, dy: number) => {
    const from = place.toImage(0, 0);
    void session.edit(
      spotsWith(moved({ ...spot, source: part === 'source' ? sourceOf(spot) : spot.source }, part, place.toImage(dx, dy), from)),
      ids,
    );
  };
  const outline = (spot: Spot, by: readonly [number, number] = [0, 0]) => {
    const points = spot.points.map((point) => shift(point, by));
    return <Stroke points={points} radius={spot.radius} place={place} className="stroke-(--color-white) opacity-25" />;
  };
  /** Where nothing good was found the grip waits beside the repair, ready to be dragged. */
  const sourceOf = (spot: Spot): [number, number] =>
    spot.source ?? [(spot.radius * 2.5 * Math.max(photo.width, photo.height)) / photo.width, 0];
  const middle = (spot: Spot) => spot.points[Math.floor((spot.points.length - 1) / 2)]!;

  return (
    <>
      <div className="absolute inset-0 cursor-none touch-none" onPointerDown={paint} />
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full">
        <Painting place={place} className="stroke-(--color-white) opacity-35" />
        {open ? (
          <>
            {outline(open)}
            {outline(open, sourceOf(open))}
            <Line place={place} dashed points={[shift(middle(open), sourceOf(open)), middle(open)]} />
          </>
        ) : null}
      </svg>
      <BrushRing place={place} radius={brush.radius} feather={brush.feather} />
      {recipe.spots.map((spot, index) => (
        <span key={spot.id} data-spot={spot.id}>
          <Grip
            at={middle(spot)}
            place={place}
            label={`Repair ${index + 1}`}
            selected={spot.id === chosen}
            onPointerDown={moveSpot}
            onSelect={() => store.set({ spot: spot.id })}
            onNudge={nudge(spot, 'spot')}
          />
          {spot.id === chosen ? (
            <Grip
              at={shift(middle(spot), sourceOf(spot))}
              place={place}
              label={`Source of repair ${index + 1}`}
              onPointerDown={moveSource}
              onNudge={nudge(spot, 'source')}
            >
              <span className="size-3 rounded-full border-2 border-(--color-white) shadow-[0_0_0_1px_rgb(0_0_0/0.55)] group-focus-visible/grip:ring-2 group-focus-visible/grip:ring-focus-ring" />
            </Grip>
          ) : null}
        </span>
      ))}
    </>
  );
}

function moved(spot: Spot, part: 'spot' | 'source', to: readonly [number, number], from: readonly [number, number]): Spot {
  const by: [number, number] = [to[0] - from[0], to[1] - from[1]];
  if (part === 'source') return { ...spot, source: shift(spot.source ?? [0, 0], by) };
  return { ...spot, points: spot.points.map((point) => shift(point, by)) };
}

/** The stroke being painted, straight from the pointer, before the engine has drawn it. */
export function Painting({ place, className }: { place: OverlayProps['place']; className: string }) {
  const stroke = useFlux((state) => state.stroke);
  return stroke ? <Stroke {...stroke} place={place} className={className} /> : null;
}
