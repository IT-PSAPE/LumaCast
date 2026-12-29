import type { FileEdit, TablePreview } from '../shared/api';
import type { DataFormat } from '../shared/kinds';
import { FileError } from './problems';
import { readBoundedFile } from './read-file';

const byteLimit = 16 * 1024 * 1024;
const cellLimit = 2_000_000;
const previewRows = 200;
const separators = { csv: ',', tsv: '\t' } as const;

/** A header row and the rows under it. JSON cells keep their own type; other cells are text. */
export interface Table { columns: string[]; rows: unknown[][] }

export async function readTable(file: string, format: DataFormat, signal?: AbortSignal): Promise<Table> {
  const bytes = await readBoundedFile(file, byteLimit, signal);
  if (!bytes) throw new FileError({ code: 'data-too-large' });
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new FileError({ code: 'not-utf8' }); }
  return parseTable(text, format);
}

export function parseTable(text: string, format: DataFormat): Table {
  if (!text.trim()) throw new FileError({ code: 'empty-table' });
  if (format === 'json') return parseJson(text);
  const [columns, ...rows] = parseDelimited(text, separators[format]);
  return { columns: columns!, rows };
}

const quote = 0x22;
const newLine = 0x0a;
const carriageReturn = 0x0d;

/** Takes each cell in one piece. Going letter by letter takes over three times as long, and the whole app waits meanwhile. */
function parseDelimited(text: string, separator: string): string[][] {
  const separates = separator.charCodeAt(0);
  const { length } = text;
  const rows: string[][] = [];
  let row: string[] = [];
  let number = 1;
  let cells = 0;
  let at = 0;

  function endField(field: string) {
    row.push(field);
    if (++cells > cellLimit) throw new FileError({ code: 'data-too-large' });
  }
  function endRow(field: string, quoted: boolean) {
    const blank = row.length === 0 && !field && !quoted;
    endField(field);
    const expected = rows[0]?.length ?? row.length;
    // Many programs leave blank lines around a table.
    if (!blank || (rows.length > 0 && expected === 1)) {
      if (row.length !== expected) throw new FileError({ code: 'uneven-rows', row: number, values: row.length, expected });
      rows.push(row);
    }
    row = [];
    number += 1;
  }
  /** From behind the opening mark to behind the closing one. Two marks inside stand for one. */
  function quotedField(): string {
    let field = '';
    for (let from = at + 1; ; from = at + 1) {
      const end = text.indexOf('"', from);
      if (end < 0) throw new FileError({ code: 'quote-mark', row: number });
      field += text.slice(from, end);
      at = end + 1;
      if (text.charCodeAt(at) !== quote) return field;
      field += '"';
    }
  }

  while (at < length) {
    const quoted = text.charCodeAt(at) === quote;
    const start = at;
    let field = quoted ? quotedField() : '';
    let code = text.charCodeAt(at);
    while (at < length && code !== separates && code !== newLine && code !== carriageReturn) {
      if (quoted || code === quote) throw new FileError({ code: 'quote-mark', row: number });
      code = text.charCodeAt(++at);
    }
    if (!quoted) field = text.slice(start, at);
    if (at >= length) {
      endRow(field, quoted);
      return rows;
    }
    at += 1;
    if (code === separates) {
      endField(field);
      if (at === length) endRow('', false);
    } else {
      endRow(field, quoted);
      if (code === carriageReturn && text.charCodeAt(at) === newLine) at += 1;
    }
  }
  return rows;
}

/** Newer than the types TypeScript has for it. */
const exactJson = JSON as unknown as {
  parse(text: string, reviver: (key: string, value: unknown, context: { source?: string }) => unknown): unknown;
  /** A value that `JSON.stringify` writes exactly as given. */
  rawJSON(text: string): object;
  isRawJSON(value: unknown): boolean;
};

/** Looking at every value takes ten times as long, so only a file that may need it pays for that. */
const mayLoseDigits = /[\d.]{16}|\de[+-]?\d/i;

/** A number's digits and power of ten, the same for every way to write it. */
function magnitude(text: string): string | undefined {
  const parts = /^-?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!parts) return undefined;
  const [, whole = '', decimals = '', power = '0'] = parts;
  const digits = (whole + decimals).replace(/^0+/, '');
  let end = digits.length;
  while (digits[end - 1] === '0') end -= 1;
  return end ? `${digits.slice(0, end)}e${Number(power) - decimals.length + digits.length - end}` : '0';
}

/** Long whole numbers, such as ids, and very large ones do not fit JavaScript's numbers. Those keep their text. */
function keepDigits(_key: string, value: unknown, { source }: { source?: string }): unknown {
  // Fifteen digits always fit.
  if (typeof value !== 'number' || !source || (source.length <= 15 && !/e/i.test(source))) return value;
  return magnitude(source) === magnitude(String(value)) ? value : exactJson.rawJSON(source);
}

function parseJson(text: string): Table {
  let value: unknown;
  try { value = mayLoseDigits.test(text) ? exactJson.parse(text, keepDigits) : JSON.parse(text); }
  catch { throw new FileError({ code: 'broken-json', line: brokenLine(text) }); }
  const records = (Array.isArray(value) ? value : [value]) as Record<string, unknown>[];
  if (records.length === 0) throw new FileError({ code: 'empty-table' });
  if (records.some((record) => !record || typeof record !== 'object' || Array.isArray(record) || exactJson.isRawJSON(record))) throw new FileError({ code: 'not-a-table' });
  const columns = [...new Set(records.flatMap((record) => Object.keys(record)))];
  if (columns.length === 0) throw new FileError({ code: 'empty-table' });
  if (columns.length * (records.length + 1) > cellLimit) throw new FileError({ code: 'data-too-large' });
  return { columns, rows: records.map((record) => columns.map((column) => Object.hasOwn(record, column) ? record[column] : undefined)) };
}

const jsonToken = /[ \t\r\n]*(?:([{}[\],:])|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y;

/** The line where JSON stops making sense. `JSON.parse` does not always say. */
function brokenLine(text: string): number | undefined {
  const open: string[] = [];
  let expects: 'value' | 'value-or-end' | 'key' | 'key-or-end' | 'colon' | 'next' = 'value';
  let end = 0;
  jsonToken.lastIndex = 0;
  try {
    for (let match = jsonToken.exec(text); match; match = jsonToken.exec(text)) {
      const [, mark, string] = match;
      const inside = open.at(-1);
      if (mark === '}' || mark === ']') {
        const closes = mark === '}' ? '{' : '[';
        if (inside !== closes || !(expects === 'next' || expects === (mark === '}' ? 'key-or-end' : 'value-or-end'))) break;
        open.pop();
        expects = 'next';
      } else if (mark === ',') {
        if (expects !== 'next' || !inside) break;
        expects = inside === '{' ? 'key' : 'value';
      } else if (mark === ':') {
        if (expects !== 'colon') break;
        expects = 'value';
      } else if (expects === 'key' || expects === 'key-or-end') {
        if (!string) break;
        expects = 'colon';
      } else if (expects === 'value' || expects === 'value-or-end') {
        if (mark) open.push(mark);
        expects = mark === '{' ? 'key-or-end' : mark === '[' ? 'value-or-end' : 'next';
      } else break;
      end = jsonToken.lastIndex;
    }
  } catch { return undefined; }
  const rest = /\S/.exec(text.slice(end));
  return text.slice(0, end + (rest?.index ?? 0)).split('\n').length;
}

function asText(value: unknown): string {
  return value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** Without this, a few cells that are kept would hold on to the text of the whole file. */
function ownCopy(text: string): string { return Buffer.from(text, 'utf16le').toString('utf16le'); }

export function previewTable({ columns, rows }: Table): TablePreview {
  const numeric = columns.map((_, index) => {
    let filled = false;
    for (const row of rows) {
      const text = asText(row[index]).trim();
      if (!text) continue;
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return false;
      filled = true;
    }
    return filled;
  });
  return {
    columns: columns.map((name, index) => ({ name: ownCopy(name), numeric: numeric[index]! })),
    rows: rows.slice(0, previewRows).map((row) => row.map((cell) => ownCopy(asText(cell)))),
    rowCount: rows.length,
  };
}

/** JSON needs a different name for each column. */
function distinctNames(columns: string[]): string[] {
  const used = new Set<string>();
  return columns.map((column, index) => {
    const base = column.trim() ? column : `Column ${index + 1}`;
    let name = base;
    for (let suffix = 2; used.has(name); suffix++) name = `${base} (${suffix})`;
    used.add(name);
    return name;
  });
}

/**
 * With the header row off, the first line of a CSV or TSV file is an ordinary row and nothing has a
 * name: JSON becomes a list of lists, and a table made from JSON starts with its first record.
 */
export function writeTable(table: Table, input: DataFormat, output: DataFormat, { columnsOut = [], headerRow = true }: FileEdit): string {
  const out = new Set(columnsOut);
  const kept = <T>(cells: T[]) => out.size ? cells.filter((_, index) => !out.has(index)) : cells;
  const columns = kept(table.columns);
  const rows = table.rows.map(kept);
  if (!headerRow && input !== 'json') rows.unshift(columns);
  if (output === 'json') {
    if (!headerRow) return `${JSON.stringify(rows.map((row) => row.map((cell) => cell ?? null)), null, 2)}\n`;
    const names = distinctNames(columns);
    // `fromEntries` leaves out nothing but fields a record never had, which are undefined.
    return `${JSON.stringify(rows.map((row) => Object.fromEntries(names.map((name, index) => [name, row[index]]))), null, 2)}\n`;
  }
  const separator = separators[output];
  const lines = headerRow ? [columns, ...rows] : rows;
  return lines.map((row) => row.map((cell) => {
    const text = asText(cell);
    return text.includes(separator) || /["\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(separator)).join('\r\n') + '\r\n';
}
