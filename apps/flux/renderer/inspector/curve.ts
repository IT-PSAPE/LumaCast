import type { Curve } from '@lumacast/photo-model';

type Points = readonly (readonly [number, number])[];
export const STRAIGHT: Curve = [[0, 0], [1, 1]];
const GAP = 0.01, MOST = 16;

/** The slope at each point, as the engine has it (Fritsch-Carlson: smooth, never past a point). */
function slopes(p: Points): number[] {
  const step = p.slice(1).map(([x, y], i) => (y - p[i]![1]) / (x - p[i]![0]));
  return p.map(([x], i) => {
    if (i === 0) return step[0]!;
    if (i === p.length - 1) return step[i - 1]!;
    const a = step[i - 1]!, b = step[i]!, left = x - p[i - 1]![0], right = p[i + 1]![0] - x;
    return a * b <= 0 ? 0 : (3 * (left + right)) / ((2 * right + left) / a + (right + 2 * left) / b);
  });
}

/** The curve as an SVG path, y up. Each stretch is one Bézier, so it is exact. */
export function curvePath(p: Points, width: number, height: number): string {
  const slope = slopes(p), at = (x: number, y: number) => `${(x * width).toFixed(2)},${((1 - Math.max(0, Math.min(1, y))) * height).toFixed(2)}`;
  let path = `M${at(0, p[0]![1])}L${at(p[0]![0], p[0]![1])}`;
  for (let i = 0; i + 1 < p.length; i++) {
    const [x, y] = p[i]!, [nx, ny] = p[i + 1]!, third = (nx - x) / 3;
    path += `C${at(x + third, y + slope[i]! * third)} ${at(nx - third, ny - slope[i + 1]! * third)} ${at(nx, ny)}`;
  }
  return `${path}L${at(1, p.at(-1)![1])}`;
}

/** Moves a point, held between the ones beside it. */
export function movePoint(p: Points, index: number, x: number, y: number): Curve {
  const low = index ? p[index - 1]![0] + GAP : 0, high = index < p.length - 1 ? p[index + 1]![0] - GAP : 1;
  return p.map((point, i) => (i === index ? [Math.max(low, Math.min(high, x)), Math.max(0, Math.min(1, y))] : [point[0], point[1]]));
}
/** Adds a point; null when there is no room for one. */
export function addPoint(p: Points, x: number, y: number): { points: Curve; index: number } | null {
  if (p.length >= MOST || p.some(([px]) => Math.abs(px - x) < GAP)) return null;
  const index = p.filter(([px]) => px < x).length, all = p.map(([px, py]): [number, number] => [px, py]);
  all.splice(index, 0, [x, Math.max(0, Math.min(1, y))]);
  return { points: all, index };
}
/** A straight line from corner to corner is no curve at all. */
export const orStraight = (p: Curve): Curve | null => (JSON.stringify(p) === JSON.stringify(STRAIGHT) ? null : p);
