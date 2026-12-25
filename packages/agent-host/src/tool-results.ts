// A tool's result as text for a model. One that is too long is shortened piece
// by piece, so what arrives is always whole JSON that says what is missing.

/** Character cap on one tool result as the model sees it. The message keeps the full value. */
const MAX_CHARS = 100 * 1024;
/** Room for a note on what was left out, with the quotes and comma around it. */
const NOTE_CHARS = 90;

function lengthOf(value: unknown): number {
  return (JSON.stringify(value) ?? 'null').length;
}

function shortenText(text: string, budget: number): string {
  let end = Math.max(0, budget - NOTE_CHARS);
  // Escapes make text longer than it looks.
  while (end > 0 && lengthOf(text.slice(0, end)) > budget - NOTE_CHARS) end = Math.floor(end * 0.8);
  return `${text.slice(0, end)}… [${text.length - end} more characters left out]`;
}

/** The first entries, whole, and as much as fits of the one after them. */
function shortenList(list: readonly unknown[], budget: number): unknown[] {
  const kept: unknown[] = [];
  let left = budget - NOTE_CHARS;
  for (const [index, entry] of list.entries()) {
    const length = lengthOf(entry) + 1;
    if (length > left) {
      if (index === 0) kept.push(shorten(entry, left));
      break;
    }
    kept.push(entry);
    left -= length;
  }
  const missing = list.length - kept.length;
  if (missing > 0) kept.push(`[${missing} more of ${list.length} left out. Ask for fewer at a time.]`);
  return kept;
}

/** Short fields stay whole; what they leave goes to the long ones in equal parts. */
function shortenRecord(record: Readonly<Record<string, unknown>>, budget: number): Record<string, unknown> {
  const entries = Object.entries(record).filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({ key, value, length: lengthOf(value), around: lengthOf(key) + 2 }));
  let left = budget - entries.reduce((sum, { around }) => sum + around, 2);
  const shortened = new Map<string, unknown>();
  for (const [index, { key, value, length }] of [...entries].sort((a, b) => a.length - b.length).entries()) {
    const share = Math.floor(left / (entries.length - index));
    const next = length <= share ? value : shorten(value, share);
    shortened.set(key, next);
    left -= Math.min(length, share);
  }
  return Object.fromEntries(entries.map(({ key }) => [key, shortened.get(key)]));
}

function shorten(value: unknown, budget: number): unknown {
  if (typeof value === 'string') return shortenText(value, budget);
  if (Array.isArray(value)) return shortenList(value, budget);
  if (typeof value === 'object' && value !== null) return shortenRecord(value as Record<string, unknown>, budget);
  return value;
}

export function serialiseToolResult(value: unknown): string {
  if (typeof value === 'string') return value.length <= MAX_CHARS ? value : shortenText(value, MAX_CHARS);
  let text: string;
  try {
    text = JSON.stringify(value) ?? 'null';
  } catch {
    return String(value).slice(0, MAX_CHARS);
  }
  // Read back first: what is shortened is what the text would have said.
  return text.length <= MAX_CHARS ? text : JSON.stringify(shorten(JSON.parse(text), MAX_CHARS));
}
