// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { link, mkdtemp, mkdir, readFile, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertData } from '../../../../apps/recast/main/data';
import { withPdf } from '../../../../apps/recast/main/documents';
import { exportJob } from '../../../../apps/recast/main/export';
import { addSources, getPreview, mediaResponse, sourcePickerOptions, type Source } from '../../../../apps/recast/main/input';
import { discoverEngines, inspectMedia, runTool } from '../../../../apps/recast/main/media';
import { EXPORT_CANCELLED_MESSAGE } from '../../../../apps/recast/shared/api';
import { categories } from '../../../../apps/recast/shared/formats';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, link: vi.fn(actual.link) };
});

function makePdf() {
  const streams = ['Alpha', 'Beta'].map((text) => `BT /F1 18 Tf 20 50 Td (${text}) Tj ET`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    ...streams.flatMap((content, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 80] /Resources << /Font << /F1 7 0 R >> >> /Contents ${4 + index * 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  return pdf + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    + offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

let root: string;
let registry: Map<string, Source>;
let engines: Awaited<ReturnType<typeof discoverEngines>>;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'recast-test-'));
  registry = new Map();
  engines = await discoverEngines();
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function admit(...files: string[]) {
  const intake = await addSources(registry, files, engines);
  expect(intake.errors).toEqual([]);
  expect(intake.files).toHaveLength(files.length);
  return intake.files.map(({ id }) => id);
}

describe('Workspace file picker', () => {
  it('uses supported inputs from the selected file type and always allows all files', () => {
    const allFiles = { name: 'All files', extensions: ['*'] };
    for (const [category, { label, inputs }] of Object.entries(categories)) {
      const options = sourcePickerOptions(category);
      expect(options.filters).toEqual(inputs.length ? [{ name: label, extensions: inputs }, allFiles] : [allFiles]);
      expect(options.properties).toEqual(['openFile', 'multiSelections']);
    }
    expect(sourcePickerOptions().filters).toEqual([allFiles]);
    expect(sourcePickerOptions('pdf').title).toBe('Add PDF documents');
  });

  it('rejects invalid native picker arguments', () => {
    for (const invalid of [null, {}, '', 'all', 'toString', '__proto__']) {
      expect(() => sourcePickerOptions(invalid)).toThrow('Choose a valid file type.');
    }
  });
});

describe('Recast exports', () => {
  it('crops in source coordinates, then rotates and resizes without clobbering an existing file', async () => {
    const source = path.join(root, 'photo.png');
    const patch = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#173b94' } }).png().toBuffer();
    await sharp({ create: { width: 100, height: 60, channels: 3, background: '#d06a84' } })
      .composite([{ input: patch, left: 10, top: 20 }]).png().toFile(source);
    const original = await readFile(source);
    const ids = await admit(source);
    await writeFile(path.join(root, 'photo-edited.png'), 'existing');
    const job = { mode: 'edit', ids, settings: {
      format: 'png', quality: 100, crop: { x: 10, y: 20, width: 30, height: 20 }, rotation: 90, resizeWidth: 40,
    } };
    const [output] = await exportJob(job, registry, root, engines);
    expect(output.name).toBe('photo-edited (2).png');
    expect(await sharp(output.path).metadata()).toMatchObject({ width: 40, height: 60, format: 'png' });
    expect((await sharp(output.path).stats()).channels.slice(0, 3).map(({ min, max }) => [min, max])).toEqual([[23, 23], [59, 59], [148, 148]]);
    expect(await readFile(source)).toEqual(original);
    expect(await readFile(path.join(root, 'photo-edited.png'), 'utf8')).toBe('existing');
    expect((await readdir(root)).filter((name) => name.startsWith('.recast-'))).toEqual([]);
    await expect(exportJob({ ...job, settings: { ...job.settings, crop: { x: 95, y: 0, width: 20, height: 20 } } }, registry, root, engines))
      .rejects.toThrow('The crop must fit inside the original image.');
  });

  it('converts metadata-oriented images and produces a smaller image with compression', async () => {
    const source = path.join(root, 'camera.jpg');
    await sharp({ create: { width: 150, height: 70, channels: 3, background: '#ab6ab0' } })
      .jpeg().withMetadata({ orientation: 6, exif: { IFD0: { Copyright: 'fixture' } } }).toFile(source);
    const ids = await admit(source);
    expect(registry.get(ids[0])?.info).toMatchObject({ width: 70, height: 150 });
    const [result] = await exportJob({ ids, mode: 'compress', settings: { format: 'webp', quality: 50 } }, registry, root, engines);
    expect(await sharp(result.path).metadata()).toMatchObject({ width: 70, height: 150, format: 'webp' });
    expect(result.bytes).toBeLessThan((await readFile(source)).length);
    const [crop] = await exportJob({
      ids, mode: 'edit', settings: { format: 'png', quality: 100, crop: { x: 10, y: 120, width: 30, height: 20 } },
    }, registry, root, engines);
    expect(await sharp(crop.path).metadata()).toMatchObject({ width: 30, height: 20 });
  });

  it('writes raster and text outputs from an actual multipage PDF', async () => {
    const source = path.join(root, 'brief.pdf');
    await writeFile(source, makePdf());
    const ids = await admit(source);
    expect(registry.get(ids[0])?.info.pages).toBe(2);
    const [text] = await exportJob({ ids, mode: 'convert', settings: { format: 'txt', quality: 100 } }, registry, root, engines);
    expect(await readFile(text.path, 'utf8')).toMatch(/Alpha\s+Beta/);
    const [page] = await exportJob({
      ids, mode: 'convert', settings: { format: 'png', quality: 100, firstPage: 2, lastPage: 2 },
    }, registry, root, engines);
    expect(page.name).toBe('brief-page-2.png');
    expect(await sharp(page.path).metadata()).toMatchObject({ width: 1800, height: 1200 });
  });

  it('rewrites a PDF and extracts a selected page when Ghostscript is available', async ({ skip }) => {
    if (!engines.ghostscript) return skip();
    const source = path.join(root, 'brief.pdf');
    await writeFile(source, makePdf());
    const ids = await admit(source);
    const [compressed] = await exportJob({
      ids, mode: 'compress', settings: { format: 'pdf', quality: 60 },
    }, registry, root, engines);
    expect(await withPdf(compressed.path, (document) => document.getPageCount())).toBe(2);
    const [edited] = await exportJob({
      ids, mode: 'edit', settings: { format: 'pdf', quality: 100, firstPage: 2, lastPage: 2 },
    }, registry, root, engines);
    expect(await withPdf(edited.path, (document) => [document.getPageCount(), document.getPage(0).getText().trim()])).toEqual([1, 'Beta']);
  });

  it('previews the requested PDF page and rejects invalid page numbers', async () => {
    const source = path.join(root, 'brief.pdf');
    await writeFile(source, makePdf());
    const [id] = await admit(source);
    const registered = registry.get(id)!;
    const first = await getPreview(registered, engines);
    const second = await getPreview(registered, engines, 2);
    expect(first.thumbnail).toMatch(/^data:image\/jpeg;base64,/);
    expect(second.thumbnail).toMatch(/^data:image\/jpeg;base64,/);
    expect(first.thumbnail).not.toBe(second.thumbnail);
    for (const invalid of [0, 1.5, 3, NaN]) expect(await getPreview(registered, engines, invalid)).toEqual({});
  });

  it('rolls back a partially published multipage export while keeping an existing result', async () => {
    const source = path.join(root, 'brief.pdf');
    await writeFile(source, makePdf());
    const ids = await admit(source);
    const secondPage = path.join(root, 'brief-page-2.png');
    await writeFile(secondPage, 'previous export');
    const controller = new AbortController();
    const reason = new Error(EXPORT_CANCELLED_MESSAGE);
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(link).mockImplementationOnce(async (from, to) => {
      await actual.link(from, to);
      controller.abort(reason);
    });
    const request = { ids, mode: 'convert', settings: { format: 'png', quality: 100 } };
    await expect(exportJob(request, registry, root, engines, controller.signal)).rejects.toBe(reason);
    expect((await readdir(root)).sort()).toEqual(['brief-page-2.png', 'brief.pdf']);
    expect(await readFile(secondPage, 'utf8')).toBe('previous export');
  });

  it('converts and trims video and extracts its audio when FFmpeg is available', async ({ skip }) => {
    if (!engines.ffmpeg || !engines.ffprobe) return skip();
    const source = path.join(root, 'clip.mp4');
    execFileSync(engines.ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=purple:s=96x64:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=350:sample_rate=44100',
      '-t', '2', '-c:v', 'mpeg4', '-c:a', 'aac', source,
    ], { timeout: 10_000 });
    const ids = await admit(source);
    expect(registry.get(ids[0])?.info).toMatchObject({ duration: 2, hasAudio: true });
    const [edited] = await exportJob({
      ids, mode: 'edit', settings: { format: 'webm', quality: 75, start: 0.5, end: 1.5 },
    }, registry, root, engines);
    const probe = await inspectMedia(engines.ffprobe, edited.path);
    expect(probe.hasVideo).toBe(true);
    expect(probe.duration).toBeCloseTo(1, 1);
    const [audio] = await exportJob({ ids, mode: 'convert', settings: { format: 'wav', quality: 85 } }, registry, root, engines);
    expect(await inspectMedia(engines.ffprobe, audio.path)).toMatchObject({ hasVideo: false, hasAudio: true });
  });

  it('archives arbitrary files, handles same names, and streams gzip content', async () => {
    await mkdir(path.join(root, 'other'));
    const source = path.join(root, 'original.unknown');
    const sameName = path.join(root, 'other', 'original.unknown');
    await writeFile(source, 'hello from recast');
    await writeFile(sameName, 'second file');
    const ids = await admit(source, sameName);
    const [zip] = await exportJob({ ids, mode: 'archive', settings: { format: 'zip', quality: 75 } }, registry, root, engines);
    const bytes = await readFile(zip.path);
    expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 3, 4]));
    expect(bytes.includes('original (2).unknown')).toBe(true);
    await expect(exportJob({ ids, mode: 'archive', settings: { format: 'gz', quality: 75 } }, registry, root, engines))
      .rejects.toThrow('GZIP takes one file');
    const [gzip] = await exportJob({
      ids: ids.slice(0, 1), mode: 'archive', settings: { format: 'gz', quality: 75 },
    }, registry, root, engines);
    expect(gunzipSync(await readFile(gzip.path)).toString()).toBe('hello from recast');
  });

  it('handles tabular edge cases and cleans up after an invalid input', async () => {
    const source = path.join(root, 'data.csv');
    await writeFile(source, 'id,note\r\n1,"Line 1\nLine ""2"""\r\n');
    const ids = await admit(source);
    const request = { ids, mode: 'convert', settings: { format: 'json', quality: 85 } };
    const [output] = await exportJob(request, registry, root, engines);
    expect(JSON.parse(await readFile(output.path, 'utf8'))).toEqual([{ id: '1', note: 'Line 1\nLine "2"' }]);
    expect(convertData('[{"x":"a\tb"},{"other":4}]'.replace('\t', '\\t'), 'json', 'tsv')).toBe('x\tother\r\n"a\tb"\t\r\n\t4\r\n');
    await writeFile(source, 'bad,bad\n1,2');
    await expect(exportJob(request, registry, root, engines)).rejects.toThrow('unique, non-empty header');
    expect((await readdir(root)).sort()).toEqual(['data.csv', 'data.json']);
  });

  it.each(['gz', 'zip'])('cancels an active %s archive and preserves files already exported', async (format) => {
    const source = path.join(root, 'record.bin');
    await writeFile(source, 'original');
    const ids = await admit(source);
    const job = { ids, mode: 'archive', settings: { format, quality: 75 } };
    const [previous] = await exportJob(job, registry, root, engines);
    const originalArchive = await readFile(previous.path);
    await truncate(source, 256 * 1024 * 1024);
    const controller = new AbortController();
    const reason = new Error(EXPORT_CANCELLED_MESSAGE);
    const running = exportJob(job, registry, root, engines, controller.signal);
    const cancelled = expect(running).rejects.toBe(reason);
    try {
      await vi.waitFor(async () => {
        const stage = (await readdir(root)).find((name) => name.startsWith('.recast-'));
        expect(stage).toBeDefined();
        expect((await stat(path.join(root, stage!, `output.${format}`))).size).toBeGreaterThan(0);
      }, { interval: 5 });
    } finally {
      controller.abort(reason);
      await cancelled;
    }
    expect((await readdir(root)).sort()).toEqual(['record.bin', previous.name].sort());
    expect(await readFile(previous.path)).toEqual(originalArchive);
    expect((await stat(source)).size).toBe(256 * 1024 * 1024);
  });

  it('terminates an active local tool before the cancelled export returns', async () => {
    const marker = path.join(root, 'running.pid');
    const controller = new AbortController();
    const reason = new Error(EXPORT_CANCELLED_MESSAGE);
    const script = 'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)';
    const running = runTool(process.execPath, ['-e', script, marker], { timeout: 15_000, signal: controller.signal });
    const cancelled = expect(running).rejects.toBe(reason);
    let pid = 0;
    try {
      await vi.waitFor(async () => {
        pid = Number(await readFile(marker, 'utf8'));
        expect(pid).toBeGreaterThan(0);
      });
    } finally {
      controller.abort(reason);
      await cancelled;
    }
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });

  it('serves byte ranges only for registered media', async () => {
    const source = path.join(root, 'test.wav');
    await writeFile(source, '0123456789');
    const ids = await admit(source);
    const url = `recast-media://preview/${ids[0]}`;
    const partial = await mediaResponse(new Request(url, { headers: { Range: 'bytes=2-4' } }), registry);
    expect(partial.status).toBe(206);
    expect(partial.headers.get('Content-Range')).toBe('bytes 2-4/10');
    expect(await partial.text()).toBe('234');
    expect((await mediaResponse(new Request(url, { headers: { Range: 'bytes=10-' } }), registry)).status).toBe(416);
    expect((await mediaResponse(new Request('recast-media://preview/unknown'), registry)).status).toBe(404);
  });
});
