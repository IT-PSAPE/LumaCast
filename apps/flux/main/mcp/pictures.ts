import { stat } from 'node:fs/promises';
import type { Photo } from '@lumacast/photo-model';

// Pictures put together for the assistant to look at.

/** Which segments (top, upper left, upper right, middle, lower left, lower right, bottom) each digit lights. */
const DIGITS = ['1110111', '0010010', '1011101', '1011011', '0111010', '1101011', '1101111', '1010010', '1111111', '1111011'];
/** Digits as shapes: text would depend on fonts the computer may not have. */
function digitPaths(text: string, x: number, y: number, height: number): string {
  const w = height * 0.5, t = height * 0.14, h = height / 2;
  const bars = [[0, 0, w, t], [0, 0, t, h], [w - t, 0, t, h], [0, h - t / 2, w, t], [0, h, t, h], [w - t, h, t, h], [0, height - t, w, t]];
  return [...text].map((digit, i) => {
    const left = x + i * (w + t * 1.6);
    return [...DIGITS[Number(digit)]!].map((on, bar) => {
      const [bx, by, bw, bh] = bars[bar]!;
      return on === '1' ? `<rect x="${left + bx!}" y="${y + by!}" width="${bw}" height="${bh}"/>` : '';
    }).join('');
  }).join('');
}

const SHEET_WIDTH = 1560;
const GAP = 4;
const columnsFor = (count: number) => (count <= 3 ? count : count <= 4 ? 2 : count <= 9 ? 3 : count <= 16 ? 4 : count <= 30 ? 6 : 8);

/** A grid, numbered from `first`. A green frame marks a pick, a red one a reject. */
export async function contactSheet(cells: { picture: Uint8Array | null; flag: Photo['flag'] }[], first = 1): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  const columns = columnsFor(cells.length), rows = Math.ceil(cells.length / columns);
  const width = Math.floor((SHEET_WIDTH - GAP * (columns + 1)) / columns), height = Math.round(width * 0.75);
  const at = (index: number) => ({ left: GAP + (index % columns) * (width + GAP), top: GAP + Math.floor(index / columns) * (height + GAP) });
  const label = Math.max(14, Math.round(width * 0.075));
  const marks = cells.map(({ flag }, index) => {
    const { left, top } = at(index), text = String(first + index), pad = label * 0.4;
    const color = flag === 'pick' ? '#3ddc84' : flag === 'reject' ? '#ff5a4f' : null;
    return `<rect x="${left}" y="${top}" width="${pad * 2 + text.length * label * 0.5 + (text.length - 1) * label * 0.22}" height="${label + pad * 2}" fill="#000" fill-opacity="0.75"/>`
      + `<g fill="#fff">${digitPaths(text, left + pad, top + pad, label)}</g>`
      + (color ? `<rect x="${left + 1.5}" y="${top + 1.5}" width="${width - 3}" height="${height - 3}" fill="none" stroke="${color}" stroke-width="3"/>` : '');
  }).join('');
  const size = { width: columns * (width + GAP) + GAP, height: rows * (height + GAP) + GAP };
  const pictures = await Promise.all(cells.map(async ({ picture }, index) => {
    if (!picture) return [];
    const { data, info } = await sharp(picture).resize(width, height, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
    const { left, top } = at(index);
    return [{ input: data, left: left + ((width - info.width) >> 1), top: top + ((height - info.height) >> 1) }];
  }));
  return sharp({ create: { ...size, channels: 3, background: '#26262a' } })
    .composite([...pictures.flat(), { input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}">${marks}</svg>`), left: 0, top: 0 }])
    .jpeg({ quality: 80 }).toBuffer();
}

/** What a picture file is, read from the file itself. */
export async function fileFacts(file: string): Promise<{ format: string; width: number; height: number; bytes: number }> {
  const { default: sharp } = await import('sharp');
  const [{ format, width, height }, { size }] = await Promise.all([sharp(file).metadata(), stat(file)]);
  return { format, width, height, bytes: size };
}

/** A picture file as it is, made small enough to look at. */
export async function shownFile(file: string, edge: number): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  return sharp(file).rotate().resize(edge, edge, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#26262a' }).toColorspace('srgb').jpeg({ quality: 85 }).toBuffer();
}

/** Two pictures next to each other: before on the left, after on the right. */
export async function sideBySide(before: Uint8Array, after: Uint8Array): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  const [a, b] = await Promise.all([sharp(before).metadata(), sharp(after).metadata()]);
  const height = Math.max(a.height, b.height);
  return sharp({ create: { width: a.width + b.width + 8, height, channels: 3, background: '#26262a' } })
    .composite([{ input: Buffer.from(before), left: 0, top: (height - a.height) >> 1 }, { input: Buffer.from(after), left: a.width + 8, top: (height - b.height) >> 1 }])
    .jpeg({ quality: 85 }).toBuffer();
}
