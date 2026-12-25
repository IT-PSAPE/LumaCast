import type { Grading as Grades, GradeWheel, Recipe } from '@lumacast/photo-model';
import { SegmentedControl } from '@lumacast/ui';
import { useState } from 'react';
import { useDrag } from '../stage/place';
import { useFlux } from '../state/store';
import { activeRecipe } from '../state/view';
import { ControlSlider } from './ControlSlider';
import { gradingOf, orNull, useNumber, useValue } from './use-edits';

type Zone = Exclude<keyof Grades, 'balance'>;
const ZONES: readonly [Zone, string][] = [
  ['shadows', 'Shadows'],
  ['midtones', 'Midtones'],
  ['highlights', 'Highlights'],
];
const NONE: GradeWheel = { hue: 0, saturation: 0, luminance: 0 };
const RANGE = { min: -100, max: 100, step: 1 };
const SIZE = 136;
const RADIUS = SIZE / 2 - 6;

/** One wheel for the chosen part of the tones: the angle is the color, the distance from the middle how much of it. */
export function Grading() {
  const [zone, setZone] = useState<Zone>('shadows');
  const wheel = useFlux((state) => activeRecipe(state)?.grading?.[zone] ?? NONE);
  const put = (recipe: Recipe, change: Partial<GradeWheel>) => {
    const grading = gradingOf(recipe);
    return { grading: orNull.grading({ ...grading, [zone]: { ...grading[zone], ...change } }) };
  };
  const color = useValue<GradeWheel>(
    (recipe) => recipe.grading?.[zone] ?? NONE,
    (recipe, { hue, saturation }) => put(recipe, { hue, saturation }),
  );
  const luminance = useNumber(
    (recipe) => recipe.grading?.[zone].luminance ?? 0,
    (recipe, value) => put(recipe, { luminance: value }),
    RANGE,
  );
  const balance = useNumber(
    (recipe) => recipe.grading?.balance ?? 0,
    (recipe, value) => ({ grading: orNull.grading({ ...gradingOf(recipe), balance: value }) }),
    RANGE,
  );
  const at = (x: number, y: number): GradeWheel => {
    const dx = x - SIZE / 2;
    const dy = y - SIZE / 2;
    return {
      ...wheel,
      hue: (Math.round((Math.atan2(dy, dx) * 180) / Math.PI) + 360) % 360,
      saturation: Math.round(Math.min(1, Math.hypot(dx, dy) / RADIUS) * 100),
    };
  };
  const drag = useDrag((start) => {
    let now = at(start.x, start.y);
    color.onDraft(now);
    return {
      onMove: ({ x, y }) => {
        now = at(x, y);
        color.onDraft(now);
      },
      onEnd: () => color.onCommit(now),
      onCancel: color.onCancel,
    };
  });
  const angle = (wheel.hue * Math.PI) / 180;
  const reach = (wheel.saturation / 100) * RADIUS;
  return (
    <>
      <SegmentedControl fill label="Tones" value={zone} onValueChange={(value) => setZone(value as Zone)}>
        {ZONES.map(([id, label]) => (
          <SegmentedControl.Label key={id} value={id} className="px-1">
            {label}
          </SegmentedControl.Label>
        ))}
      </SegmentedControl>
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${ZONES.find(([id]) => id === zone)![1]} color`}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={Math.round(wheel.hue)}
        aria-valuetext={`Hue ${Math.round(wheel.hue)}°, ${Math.round(wheel.saturation)}%`}
        onPointerDown={drag}
        onDoubleClick={() => color.onCommit({ ...wheel, hue: 0, saturation: 0 })}
        onKeyDown={(event) => {
          const by = event.shiftKey ? 10 : 1;
          const move = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, by], ArrowDown: [0, -by] }[event.key];
          if (!move) return;
          event.preventDefault();
          event.stopPropagation();
          color.onCommit({
            ...wheel,
            hue: (wheel.hue + move[0]! + 360) % 360,
            saturation: Math.max(0, Math.min(100, wheel.saturation + move[1]!)),
          });
        }}
        className="relative my-1 cursor-crosshair touch-none self-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        style={{ width: SIZE, height: SIZE }}
      >
        <span
          className="absolute inset-1.5 rounded-full"
          style={{
            background:
              'radial-gradient(closest-side, var(--color-gray-500), transparent), conic-gradient(from 90deg, #d04a4a, #c9b13c, #4fae57, #3aaeb4, #4a68d4, #b84fb4, #d04a4a)',
          }}
        />
        <span
          className="pointer-events-none absolute size-3 -translate-1/2 rounded-full border-2 border-(--color-white) shadow-[0_0_0_1px_rgb(0_0_0/0.6)]"
          style={{ left: SIZE / 2 + Math.cos(angle) * reach, top: SIZE / 2 + Math.sin(angle) * reach }}
        />
      </div>
      <ControlSlider {...luminance} subject={`${luminance.subject}/${zone}`} label="Luminance" {...RANGE} />
      <ControlSlider {...balance} label="Balance" {...RANGE} />
    </>
  );
}
