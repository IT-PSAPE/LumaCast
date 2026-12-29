import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseTable, previewTable, readTable, writeTable } from '../../../apps/recast/main/data';
import type { DataFormat } from '../../../apps/recast/shared/kinds';

const convert = (text: string, input: DataFormat, output: DataFormat, edit = {}) => writeTable(parseTable(text, input), input, output, edit);
const problemOf = (text: string, format: DataFormat) => {
  try { parseTable(text, format); return undefined; }
  catch (error) { return (error as { problem?: unknown }).problem; }
};

describe('tables', () => {
  it('keeps quotes, line breaks and separators through every format', () => {
    const csv = 'name,notes\r\nAda,"line 1\nline ""2"", end"\r\n';
    const json = convert(csv, 'csv', 'json');
    expect(JSON.parse(json)).toEqual([{ name: 'Ada', notes: 'line 1\nline "2", end' }]);
    expect(convert(convert(json, 'json', 'tsv'), 'tsv', 'csv')).toBe(csv);
  });

  it('reads every way a cell and a line can end', () => {
    const rows = (text: string) => { const { columns, rows: rest } = parseTable(text, 'csv'); return [columns, ...rest]; };
    expect(rows('a,b\r1,\r\n"","x"')).toEqual([['a', 'b'], ['1', ''], ['', 'x']]);
    expect(rows('a,b\n,')).toEqual([['a', 'b'], ['', '']]);
    expect(rows('\n\na\n\n""\n')).toEqual([['a'], [''], ['']]);
    for (const text of ['a"b', '"a"b', '"a', '"a""', 'a,b\n1,2"']) expect(problemOf(text, 'csv'), text).toMatchObject({ code: 'quote-mark' });
  });

  it('leaves columns out in every direction', () => {
    expect(convert('a,b,c\n1,2,3', 'csv', 'tsv', { columnsOut: [1] })).toBe('a\tc\r\n1\t3\r\n');
    expect(JSON.parse(convert('a,b,c\n1,2,3', 'csv', 'json', { columnsOut: [0, 2] }))).toEqual([{ b: '2' }]);
    expect(JSON.parse(convert('[{"a":1,"b":{"c":2}}]', 'json', 'json', { columnsOut: [0] }))).toEqual([{ b: { c: 2 } }]);
  });

  it('treats the first line as an ordinary row when the header row is off', () => {
    expect(JSON.parse(convert('1,2\n3,4', 'csv', 'json', { headerRow: false }))).toEqual([['1', '2'], ['3', '4']]);
    expect(convert('1,2\n3,4', 'csv', 'tsv', { headerRow: false })).toBe('1\t2\r\n3\t4\r\n');
    expect(convert('[{"a":1},{"a":null}]', 'json', 'csv', { headerRow: false })).toBe('1\r\n\r\n');
  });

  it('gives JSON a different name for each column', () => {
    expect(JSON.parse(convert('id,id,\nA,B,C', 'csv', 'json'))).toEqual([{ id: 'A', 'id (2)': 'B', 'Column 3': 'C' }]);
  });

  it('keeps JSON values and missing fields as they are', () => {
    const records = [{ a: 1, b: null }, { a: true, c: [1] }];
    expect(JSON.parse(convert(JSON.stringify(records), 'json', 'json'))).toEqual(records);
  });

  it('keeps every digit of a JSON number', () => {
    const json = '[{"id":12345678901234567890,"big":1e400,"tiny":1e-400,"fine":0.12345678901234567891,"deep":{"x":[9007199254740993]},"plain":1.50}]';
    const table = parseTable(json, 'json');
    expect(convert(json, 'json', 'json').replace(/\s/g, '')).toBe(json.replace('1.50', '1.5'));
    expect(convert(json, 'json', 'csv').split('\r\n')[1]).toBe('12345678901234567890,1e400,1e-400,0.12345678901234567891,"{""x"":[9007199254740993]}",1.5');
    const { rows, columns } = previewTable(table);
    expect(rows[0]!.slice(0, 2)).toEqual(['12345678901234567890', '1e400']);
    expect(columns.map((column) => column.numeric)).toEqual([true, true, true, true, false, true]);
    expect(table.rows[0]![5]).toBe(1.5);
    expect(problemOf('[12345678901234567890]', 'json')).toEqual({ code: 'not-a-table' });
  });

  it('says where a table is broken', () => {
    expect(problemOf('a,b\n1,2\n1,2,3', 'csv')).toEqual({ code: 'uneven-rows', row: 3, values: 3, expected: 2 });
    expect(problemOf('a,b\n1,"2" x', 'csv')).toEqual({ code: 'quote-mark', row: 2 });
    expect(problemOf('a,b\n1,"2', 'csv')).toEqual({ code: 'quote-mark', row: 2 });
    expect(problemOf('[\n  {"a": 1},\n  {"a": x}\n]', 'json')).toEqual({ code: 'broken-json', line: 3 });
    expect(problemOf('[\n{"a": 1,}\n]', 'json')).toEqual({ code: 'broken-json', line: 2 });
    expect(problemOf('[{"a": 1}\n', 'json')).toMatchObject({ code: 'broken-json' });
    expect(problemOf('[1, 2]', 'json')).toEqual({ code: 'not-a-table' });
    expect(problemOf('[]', 'json')).toEqual({ code: 'empty-table' });
    expect(problemOf(' \n', 'csv')).toEqual({ code: 'empty-table' });
  });

  it('ignores blank lines at the end', () => {
    expect(parseTable('a,b\n1,2\n\n\n', 'csv').rows).toEqual([['1', '2']]);
  });

  it('refuses more than two million cells', () => {
    expect(problemOf(`${','.repeat(999)}\n`.repeat(2001), 'csv')).toEqual({ code: 'data-too-large' });
  });

  it('previews 200 rows and finds number columns', () => {
    const preview = previewTable(parseTable(`n,t,e\n${Array.from({ length: 300 }, (_, index) => `${index}.5,x${index},`).join('\n')}`, 'csv'));
    expect(preview.rows).toHaveLength(200);
    expect(preview.rowCount).toBe(300);
    expect(preview.columns).toEqual([{ name: 'n', numeric: true }, { name: 't', numeric: false }, { name: 'e', numeric: false }]);
  });
});

describe('table files', () => {
  let folder: string;
  beforeAll(async () => { folder = await mkdtemp(path.join(tmpdir(), 'recast-data-')); });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  it('refuses other encodings and more than 16 MB, and reads a byte order mark', async () => {
    const file = path.join(folder, 'table.csv');
    await writeFile(file, Buffer.from([0x61, 0xff, 0xfe]));
    await expect(readTable(file, 'csv')).rejects.toMatchObject({ problem: { code: 'not-utf8' } });
    await writeFile(file, '\ufeffa,b\n1,2');
    expect((await readTable(file, 'csv')).columns).toEqual(['a', 'b']);
    await truncate(file, 16 * 1024 * 1024 + 1);
    await expect(readTable(file, 'csv')).rejects.toMatchObject({ problem: { code: 'data-too-large' } });
  });
});
