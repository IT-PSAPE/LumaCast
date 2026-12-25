// Where tiles go. Only those in sight, and a few around them, are on the page.

export interface Layout { columns: number; tileWidth: number; tileHeight: number; length: number; first: number; last: number }
export const GAP = 6, PAD = 8;
const SPARE = 3;

/** One row that runs sideways, its tiles as high as the tray. */
export function strip(count: number, room: { width: number; height: number }, scroll: number): Layout {
  const tileHeight = Math.max(40, room.height - PAD * 2), tileWidth = Math.round(tileHeight * 1.5), step = tileWidth + GAP;
  const first = Math.max(0, Math.floor((scroll - PAD) / step) - SPARE), last = Math.min(count, Math.ceil((scroll + room.width) / step) + SPARE);
  return { columns: count, tileWidth, tileHeight, length: count * step - GAP + PAD * 2, first, last };
}

/** Rows that run down, with as many tiles across as fit. */
export function grid(count: number, room: { width: number; height: number }, scroll: number, size: number): Layout {
  const inner = room.width - PAD * 2, columns = Math.max(1, Math.round((inner + GAP) / (size + GAP)));
  const tileWidth = (inner - GAP * (columns - 1)) / columns, tileHeight = Math.round(tileWidth / 1.5), step = tileHeight + GAP, rows = Math.ceil(count / columns);
  const first = Math.max(0, Math.floor((scroll - PAD) / step) - 1) * columns, last = Math.min(count, (Math.ceil((scroll + room.height) / step) + 1) * columns);
  return { columns, tileWidth, tileHeight, length: rows * step - GAP + PAD * 2, first, last };
}
