import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZipFile } from 'yazl';
import { detectDocumentKind, extractDocumentText } from '../../../packages/agent-host/src/document-extraction';

const parsers = vi.hoisted(() => ({
  pdf: vi.fn(),
  docx: vi.fn(),
}));
vi.mock('pdf-parse/lib/pdf-parse.js', () => ({ default: parsers.pdf }));
vi.mock('mammoth', () => ({ default: { extractRawText: parsers.docx } }));

let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cast-extraction-'));
  parsers.pdf.mockReset();
  parsers.docx.mockReset();
});
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); vi.restoreAllMocks(); });

async function document(name: string, content: string | Buffer) {
  const file = path.join(directory, name);
  await fs.writeFile(file, content);
  return file;
}

describe('agent document extraction', () => {
  it('normalizes text, strips BOM, collapses blank lines and truncates on a nearby line break', async () => {
    const file = await document('Notes.TXT', '\ufefffirst\r\nsecond\r\n\r\n\r\n\r\nthird\r\nfourth');
    expect(detectDocumentKind(file)).toBe('text');
    expect(await extractDocumentText(file, { maxChars: 13 })).toEqual({
      kind: 'text', fileName: 'Notes.TXT', text: 'first\nsecond', charCount: 12,
      truncated: true, pageCount: null, title: null,
    });
    expect((await extractDocumentText(file)).text).toBe('first\nsecond\n\n\nthird\nfourth');
    const markdown = await document('notes.md', 'abcdefghi');
    expect(await extractDocumentText(markdown, { maxChars: 3 })).toMatchObject({ text: 'abc', truncated: true });
    const csv = await document('data.csv', 'a,b\r\n1,2');
    expect(await extractDocumentText(csv)).toMatchObject({ kind: 'csv', text: 'a,b\n1,2', truncated: false });
  });

  it('formats valid JSON and preserves invalid JSON for inspection', async () => {
    const valid = await document('valid.json', '{"answer":42}');
    const invalid = await document('invalid.json', '{broken');
    expect((await extractDocumentText(valid)).text).toBe('{\n  "answer": 42\n}');
    expect((await extractDocumentText(invalid)).text).toBe('{broken');
  });

  it('rejects unreadable, non-file, oversized and unsupported inputs before parsing', async () => {
    const file = await document('notes.xyz', '12345');
    expect(detectDocumentKind(file)).toBeNull();
    await expect(extractDocumentText(path.join(directory, 'missing.txt'))).rejects.toMatchObject({ code: 'unreadable' });
    await expect(extractDocumentText(directory)).rejects.toMatchObject({ code: 'unreadable' });
    await expect(extractDocumentText(file, { maxFileBytes: 4 })).rejects.toMatchObject({ code: 'too-large' });
    await expect(extractDocumentText(file, { maxFileBytes: 5 })).rejects.toMatchObject({ code: 'unsupported' });
    expect(parsers.pdf).not.toHaveBeenCalled();
    expect(parsers.docx).not.toHaveBeenCalled();
  });

  it('extracts PDF metadata and reports parser failure', async () => {
    const file = await document('report.pdf', '%PDF-test');
    parsers.pdf.mockResolvedValueOnce({ text: 'a\r\nb', numpages: 2, info: { Title: 'Report' } });
    expect(await extractDocumentText(file)).toMatchObject({ kind: 'pdf', text: 'a\nb', pageCount: 2, title: 'Report' });
    expect(parsers.pdf).toHaveBeenCalledWith(Buffer.from('%PDF-test'));
    parsers.pdf.mockResolvedValueOnce({ text: '', numpages: undefined, info: { Title: '  ' } });
    expect(await extractDocumentText(file)).toMatchObject({ pageCount: null, title: null });
    parsers.pdf.mockRejectedValueOnce(new Error('bad PDF'));
    await expect(extractDocumentText(file)).rejects.toMatchObject({ code: 'parse-failed', message: expect.stringContaining('bad PDF') });
  });

  it('extracts DOCX text, logs parser warnings, and surfaces failures', async () => {
    const archive = new JSZip().file('word/document.xml', '<w:document/>').file('word/media/image.png', Buffer.alloc(1_000, 7));
    const file = await document('notes.docx', await archive.generateAsync({ type: 'nodebuffer' }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    parsers.docx.mockResolvedValueOnce({ value: 'a\r\nb', messages: [{ type: 'warning', message: 'unsupported style' }] });
    expect(await extractDocumentText(file)).toMatchObject({ kind: 'docx', text: 'a\nb', pageCount: null });
    expect(parsers.docx).toHaveBeenCalledWith({ path: file });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unsupported style'));
    parsers.docx.mockRejectedValueOnce('bad DOCX');
    await expect(extractDocumentText(file)).rejects.toMatchObject({ code: 'parse-failed', message: expect.stringContaining('bad DOCX') });
  });
  // Unpacks over 100 MB, which takes seconds on a busy runner with coverage on.
  it('refuses a small DOCX that unpacks to far more, before it is parsed', async () => {
    const part = Buffer.alloc(60 * 1024 * 1024, 32);
    const archive = new ZipFile();
    for (const name of ['word/document.xml', 'word/styles.xml']) archive.addBuffer(part, name);
    archive.end();
    const file = path.join(directory, 'bomb.docx');
    await fs.writeFile(file, archive.outputStream);
    expect((await fs.stat(file)).size).toBeLessThan(1024 * 1024);
    await expect(extractDocumentText(file)).rejects.toMatchObject({ code: 'too-large' });
    expect(parsers.docx).not.toHaveBeenCalled();
  }, 30_000);

  it('reports a DOCX that is not an archive', async () => {
    const file = await document('text.docx', 'plain text');
    await expect(extractDocumentText(file)).rejects.toMatchObject({ code: 'parse-failed' });
  });
});
