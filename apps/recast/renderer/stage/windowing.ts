import { clamp } from './view';

/** Which rows of a long list are on screen, with a few more either side. `last` is not included. */
export function rowsInView(scroll: number, height: number, rowHeight: number, count: number, extra = 1): { first: number; last: number } {
  const first = clamp(Math.floor(scroll / rowHeight) - extra, 0, count);
  return { first, last: clamp(Math.ceil((scroll + height) / rowHeight) + extra, first, count) };
}

/** Columns between two places, from the running total of their widths (one longer than the list). */
export function columnsInView(edges: readonly number[], scroll: number, width: number): { first: number; last: number } {
  const count = edges.length - 1;
  let first = 0;
  while (first < count && edges[first + 1]! <= scroll) first++;
  let last = first;
  while (last < count && edges[last]! < scroll + width) last++;
  return { first, last };
}

const characterWidth = 8.5;
const cellGap = 32;
const tick = 22;

/** Wide enough for what each column holds, within reason, then spread over the room there is. */
export function columnWidths(columns: readonly { name: string }[], rows: readonly (readonly string[])[], room: number): number[] {
  const sample = rows.slice(0, 200);
  const wanted = columns.map(({ name }, index) => {
    const longest = sample.reduce((most, row) => Math.max(most, (row[index] ?? '').length), 0);
    return Math.ceil(clamp(Math.max(longest * characterWidth, name.length * 7 + tick) + cellGap, 96, 320));
  });
  const total = wanted.reduce((sum, width) => sum + width, 0);
  if (!total || total >= room) return wanted;
  return wanted.map((width) => Math.floor((width / total) * room));
}

/** Leaves out, or brings back, everything between two places in one go. The list stays sorted. */
export function setRun(out: readonly number[], from: number, to: number, keep: boolean): number[] {
  const next = new Set(out);
  for (let item = Math.min(from, to); item <= Math.max(from, to); item++) {
    if (keep) next.delete(item);
    else next.add(item);
  }
  return [...next].sort((a, b) => a - b);
}
