import { maskAdjustmentsSchema, type Mask, type MaskShape } from '@lumacast/photo-model';

export type Kind = MaskShape['type'];
export const KINDS: readonly [Kind, string][] = [['linear', 'Linear'], ['radial', 'Radial'], ['brush', 'Brush'], ['luminance', 'Brightness']];
export const kindName = (kind: Kind) => KINDS.find(([id]) => id === kind)![1];
/** The model's limits. */
export const MOST_MASKS = 32, MOST_PARTS = 12;

/** Where a new shape starts: in view, ready to be dragged into place. `at` is the middle of what the stage shows. */
export function newShape(kind: Kind, at: readonly [number, number]): MaskShape {
  const [x, y] = at;
  if (kind === 'linear') return { type: 'linear', from: [x, y - 0.18], to: [x, y + 0.18] };
  if (kind === 'radial') return { type: 'radial', center: [x, y], radiusX: 0.16, radiusY: 0.16, angle: 0, feather: 50 };
  if (kind === 'brush') return { type: 'brush', strokes: [] };
  return { type: 'luminance', min: 0.6, max: 1, feather: 50 };
}

export function newMask(kind: Kind, at: readonly [number, number], masks: readonly Mask[]): Mask {
  const names = new Set(masks.map(({ name }) => name)), base = kindName(kind);
  let name = base;
  for (let n = 2; names.has(name); n++) name = `${base} ${n}`;
  return { id: crypto.randomUUID(), name, enabled: true, invert: false, parts: [{ op: 'add', shape: newShape(kind, at) }], adjustments: maskAdjustmentsSchema.parse({}) };
}
