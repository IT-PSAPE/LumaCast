import { open } from 'node:fs/promises';

export async function readBoundedFile(file: string, limit: number, message: string, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error(message);
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      signal?.throwIfAborted();
      const result = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    if (bytesRead > stat.size) throw new Error('The source changed while it was being read. Add it again and retry.');
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export function parseDelimited(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;

  function finishField() {
    row.push(field);
    field = '';
    closedQuote = false;
  }

  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        quoted = false;
        closedQuote = true;
      }
      continue;
    }
    if (char === separator) finishField();
    else if (char === '\n' || char === '\r') {
      finishField();
      rows.push(row);
      row = [];
      if (char === '\r' && text[index + 1] === '\n') index++;
    } else if (closedQuote) throw new Error('A quoted field must end at a separator or line break.');
    else if (char === '"') {
      if (field) throw new Error('Quotes inside a field must be escaped.');
      quoted = true;
    } else field += char;
  }
  if (quoted) throw new Error('A quoted field is missing its closing quote.');
  if (field || row.length || closedQuote) {
    finishField();
    rows.push(row);
  }
  if (rows.length === 0) throw new Error('The table is empty.');
  if (rows.some((cells) => cells.length !== rows[0].length)) {
    throw new Error('Each row must have the same number of fields as the header.');
  }
  return rows;
}

function writeDelimited(rows: readonly unknown[][], separator: string): string {
  return rows.map((row) => row.map((value) => {
    const field = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    return field.includes(separator) || /["\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
  }).join(separator)).join('\r\n') + '\r\n';
}

function jsonRows(value: unknown): unknown[][] {
  const records = Array.isArray(value) ? value : [value];
  if (records.length === 0 || records.some((record) => !record || typeof record !== 'object' || Array.isArray(record))) {
    throw new Error('To export a table, use a JSON object or a non-empty array of objects.');
  }
  const columns = [...new Set(records.flatMap((record) => Object.keys(record)))];
  if (columns.length === 0) throw new Error('The JSON records have no fields.');
  if (columns.length * records.length > 2_000_000) throw new Error('The resulting table is too large.');
  return [columns, ...records.map((record) => columns.map((column) => Object.hasOwn(record, column) ? record[column] : null))];
}

export function convertData(text: string, input: string, output: string): string {
  if (input === 'json') {
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new Error('The source contains invalid JSON.'); }
    if (output === 'json') return JSON.stringify(value, null, 2) + '\n';
    return writeDelimited(jsonRows(value), output === 'csv' ? ',' : '\t');
  }
  const rows = parseDelimited(text, input === 'csv' ? ',' : '\t');
  if (output !== 'json') return writeDelimited(rows, output === 'csv' ? ',' : '\t');
  const [headers, ...records] = rows;
  if (headers.some((name) => !name.trim()) || new Set(headers).size !== headers.length) {
    throw new Error('Use a unique, non-empty header for each column before exporting JSON.');
  }
  return JSON.stringify(records.map((cells) => Object.fromEntries(headers.map((name, index) => [name, cells[index]]))), null, 2) + '\n';
}
