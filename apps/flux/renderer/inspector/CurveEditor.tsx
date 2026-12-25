import type { Curve, Curves } from '@lumacast/photo-model';
import { cn, SegmentedControl } from '@lumacast/ui';
import { useState, type KeyboardEvent } from 'react';
import { useDrag } from '../stage/place';
import { useFlux } from '../state/store';
import { activeRecipe } from '../state/view';
import { addPoint, curvePath, movePoint, orStraight, STRAIGHT } from './curve';
import { orNull, useValue } from './use-edits';

type Channel = keyof Curves;
const CHANNELS: readonly [Channel, string, string][] = [
  ['rgb', 'RGB', 'stroke-(--text-color-primary)'],
  ['red', 'R', 'stroke-error'],
  ['green', 'G', 'stroke-success'],
  ['blue', 'B', 'stroke-brand'],
];
const NO_CURVES: Curves = { rgb: null, red: null, green: null, blue: null };
const W = 275;
const H = 176;
const REACH = 12;

/** Press the curve to add a point, drag to move it, double-click to remove it. */
export function CurveEditor() {
  const [channel, setChannel] = useState<Channel>('rgb');
  const curve = useValue<Curve | null>(
    (recipe) => recipe.curves?.[channel] ?? null,
    (recipe, value) => ({ curves: orNull.curves({ ...(recipe.curves ?? NO_CURVES), [channel]: value }) }),
  );
  // With several photos the line is the open photo's; a change goes to all.
  const all = useFlux((state) => activeRecipe(state)?.curves ?? null);
  const points = all?.[channel] ?? STRAIGHT;
  const color = CHANNELS.find(([id]) => id === channel)![2];
  const nearest = (x: number, y: number) => points.findIndex(([px, py]) => Math.hypot(px * W - x, (1 - py) * H - y) < REACH);

  const drag = useDrag(({ x, y }) => {
    const found = nearest(x, y);
    const added = found < 0 ? addPoint(points, x / W, 1 - y / H) : null;
    if (found < 0 && !added) return null;
    const start = added?.points ?? points;
    const index = added?.index ?? found;
    const from = start[index]!;
    let now = start;
    if (added) curve.onDraft(start);
    return {
      onMove: ({ dx, dy, shift }) => {
        const pace = shift ? 0.25 : 1;
        now = movePoint(start, index, from[0] + (dx / W) * pace, from[1] - (dy / H) * pace);
        curve.onDraft(now);
      },
      onEnd: (_point, moved) => {
        if (moved || added) curve.onCommit(orStraight(now));
      },
      onCancel: curve.onCancel,
    };
  });
  const remove = (index: number) => {
    if (index > 0 && index < points.length - 1) curve.onCommit(orStraight(points.filter((_, i) => i !== index)));
  };
  function key(event: KeyboardEvent, index: number) {
    const [x, y] = points[index]!;
    const by = event.shiftKey ? 0.1 : 0.01;
    const move = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, by], ArrowDown: [0, -by] }[event.key];
    if (move) curve.onCommit(orStraight(movePoint(points, index, x + move[0]!, y + move[1]!)));
    else if (event.key === 'Delete' || event.key === 'Backspace') remove(index);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <>
      <SegmentedControl fill label="Channel" value={channel} onValueChange={(value) => setChannel(value as Channel)}>
        {CHANNELS.map(([id, label]) => (
          <SegmentedControl.Label key={id} value={id}>
            {label}
          </SegmentedControl.Label>
        ))}
      </SegmentedControl>
      <svg
        data-own-keys=""
        width={W}
        height={H}
        className="cursor-crosshair touch-none overflow-visible rounded-hairline bg-tertiary"
        onPointerDown={drag}
        onDoubleClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          remove(nearest(event.clientX - rect.left, event.clientY - rect.top));
        }}
      >
        <path
          aria-hidden="true"
          className="fill-none stroke-(--border-color-primary)"
          d={`${[1, 2, 3].map((n) => `M${(W * n) / 4},0V${H}M0,${(H * n) / 4}H${W}`).join('')}M0,${H}L${W},0`}
        />
        {channel === 'rgb'
          ? CHANNELS.slice(1).map(([id, , stroke]) =>
              all?.[id] ? (
                <path key={id} aria-hidden="true" d={curvePath(all[id], W, H)} className={cn('fill-none opacity-50', stroke)} />
              ) : null,
            )
          : null}
        <path aria-hidden="true" d={curvePath(points, W, H)} className={cn('fill-none stroke-[1.5]', color)} />
        {points.map(([x, y], index) => (
          <circle
            key={index}
            role="button"
            tabIndex={0}
            aria-label={`Point ${index + 1}: ${Math.round(x * 100)} in, ${Math.round(y * 100)} out`}
            cx={x * W}
            cy={(1 - y) * H}
            r={4}
            onKeyDown={(event) => key(event, index)}
            className={cn(
              'cursor-move fill-(--background-color-primary) stroke-[1.5] outline-none focus-visible:fill-(--color-brand)',
              color,
            )}
          />
        ))}
      </svg>
    </>
  );
}
