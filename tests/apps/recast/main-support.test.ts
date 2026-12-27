import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderMemory } from '../../../apps/recast/main/folder-memory';
import { keptPages, pageList } from '../../../apps/recast/main/pages';
import { sliceWave } from '../../../apps/recast/main/previews';
import { Toolbox } from '../../../apps/recast/main/tools';
import { checkChoices, checkEdit, checkExport } from '../../../apps/recast/main/validate';
import { Cache, Lane } from '../../../apps/recast/main/work';
import type { Choices, FileInfo, VideoChoices } from '../../../apps/recast/shared/api';

const video: FileInfo = { id: 'v', name: 'v.mp4', bytes: 1, extension: 'mp4', kind: 'video', width: 1920, height: 1080, duration: 60, playable: true };
const choices: VideoChoices = {
  kind: 'video', format: 'mp4', quality: 80, codec: 'h264', encodeSpeed: 'balanced', evenLoudness: false,
  colour: 'standard', keepSubtitles: true, keepDetails: false,
};
const tools = new Toolbox();
tools.media = { ffmpeg: 'ffmpeg', version: '', encoders: new Set(['libx264', 'aac', 'libmp3lame', 'libvpx-vp9', 'libopus']), filters: new Set() };
const canMake = (asked: Choices) => tools.canMake(asked);

describe('what the window may ask', () => {
  it('keeps crops and times inside the file', () => {
    const cuts = [{ start: 10, end: 20 }, { start: 30, end: 30 }];
    expect(checkEdit({ start: 5, cuts, separate: true }, video)).toMatchObject({ start: 5, cuts, separate: true });
    expect(checkEdit({ crop: { x: 0, y: 0, width: 1920, height: 1080 }, start: 1, end: 60.01 }, video)).toMatchObject({ start: 1, end: 60 });
    for (const edit of [
      { crop: { x: 1, y: 0, width: 1920, height: 1080 } }, { crop: { x: 0.5, y: 0, width: 10, height: 10 } }, { crop: { x: -1, y: 0, width: 10, height: 10 } },
      { rotation: 45 }, { start: 30, end: 20 }, { start: Number.NaN }, { cuts: [{ start: 20, end: 10 }] }, { cuts: [{ start: 0, end: 5 }] }, { cuts: [{ start: 9, end: 20 }, { start: 15, end: 30 }] }, { start: 12, cuts: [{ start: 10, end: 20 }] }, { cuts: 3 }, { separate: 1 }, { end: 61 }, { speed: 8 }, { mirrored: 1 }, { pagesOut: [1] }, null,
    ]) expect(() => checkEdit(edit, video), JSON.stringify(edit)).toThrow();
  });

  it('copies known fields only', () => {
    expect(checkEdit({ surprise: '/etc/passwd' }, video)).not.toHaveProperty('surprise');
    expect(checkChoices({ ...choices, surprise: 1 })).not.toHaveProperty('surprise');
  });

  it('refuses choices of the wrong kind, format or range', () => {
    for (const wrong of [{ format: 'png' }, { quality: 0 }, { quality: '80' }, { codec: 'mpeg2' }, { totalBytes: -1 }, { channels: 6 }, { colour: undefined }]) {
      expect(() => checkChoices({ ...choices, ...wrong }), JSON.stringify(wrong)).toThrow();
    }
  });

  it('checks the files, and what this FFmpeg can make', () => {
    const find = (id: string) => id === 'v' ? video : undefined;
    const ask = (id: string, change = {}, list = [{ id, edit: {} }]) => () => checkExport({ files: list, choices: { ...choices, ...change } }, find, canMake);
    expect(ask('v')).not.toThrow();
    expect(ask('x')).toThrow();
    expect(ask('v', {}, [])).toThrow();
    expect(ask('v', {}, [{ id: 'v', edit: {} }, { id: 'v', edit: {} }])).toThrow();
    expect(ask('v', { format: 'webm' })).toThrow();
    expect(ask('v', { format: 'webm', codec: 'vp9' })).not.toThrow();
    expect(ask('v', { format: 'flac' })).toThrow();
    expect(ask('v', { codec: 'h265' })).toThrow();
    expect(ask('v', { codec: 'h265', format: 'mp3' })).not.toThrow();
    expect(() => checkExport({ files: [{ id: 'v', edit: {} }], choices: { kind: 'data', format: 'csv' } }, find, canMake)).toThrow();
    expect(() => checkExport({ files: [{ id: 'v', edit: {} }], choices: { kind: 'archive', format: 'zip' } }, find, canMake)).not.toThrow();
  });
});

describe('pages and waves', () => {
  it('lists scattered pages for Ghostscript', () => {
    expect(pageList(keptPages(10, [4, 5, 9]))).toBe('1-3,6-8,10');
    expect(keptPages(2, [1, 2])).toEqual([]);
  });

  it('keeps short peaks when a wave is sliced', () => {
    const peaks = new Array<number>(100).fill(0.1);
    peaks[42] = 1;
    expect(sliceWave(peaks, 10, 0, 10, 10)).toEqual([0.1, 0.1, 0.1, 0.1, 1, 0.1, 0.1, 0.1, 0.1, 0.1]);
    expect(sliceWave(peaks, 10, 5, 10, 5)).toEqual([0.1, 0.1, 0.1, 0.1, 0.1]);
  });
});

describe('shared work', () => {
  it('runs a few jobs at once and lets a waiting one leave', async () => {
    const lane = new Lane(2);
    let busy = 0;
    let most = 0;
    const work = async () => { most = Math.max(most, ++busy); await new Promise((resolve) => { setTimeout(resolve, 5); }); busy -= 1; };
    const left = new AbortController();
    const skipped = vi.fn(work);
    const jobs = Array.from({ length: 8 }, () => lane.run(work));
    const leaving = lane.run(skipped, left.signal);
    left.abort(new Error('gone'));
    await expect(leaving).rejects.toThrow('gone');
    await Promise.all(jobs);
    await lane.run(work);
    expect(most).toBe(2);
    expect(skipped).not.toHaveBeenCalled();
  });

  it('shares unfinished work, forgets failures and stays within its size', async () => {
    const cache = new Cache(10);
    const make = vi.fn(async () => 'x');
    await Promise.all([cache.get('a:1', make, () => 6), cache.get('a:1', make, () => 6)]);
    expect(make).toHaveBeenCalledTimes(1);
    await cache.get('b:1', make, () => 6);
    await cache.get('a:1', make, () => 6);
    expect(make).toHaveBeenCalledTimes(3);
    await expect(cache.get('c', () => Promise.reject(new Error('no')), () => 1)).rejects.toThrow();
    expect(await cache.get('c', make, () => 1)).toBe('x');
  });
});

describe('the export folder', () => {
  let folder: string;
  beforeEach(async () => { folder = await mkdtemp(path.join(tmpdir(), 'recast-folder-')); });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it('is remembered, survives a damaged file and falls back when it is gone', async () => {
    const file = path.join(folder, 'recast.json');
    const chosen = path.join(folder, 'Chosen');
    await mkdir(chosen);
    await new FolderMemory(file, folder).remember(chosen);
    expect(await new FolderMemory(file, folder).current()).toBe(chosen);
    await rm(chosen, { recursive: true });
    // An export must not land somewhere nobody chose. Only the dialog starts elsewhere.
    expect(await new FolderMemory(file, folder).current()).toBe(chosen);
    expect(await new FolderMemory(file, folder).startingPoint()).toBe(folder);
    await writeFile(file, '{"exportFol');
    expect(await new FolderMemory(file, folder).current()).toBe(folder);
    await new FolderMemory(file, folder).remember(folder);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ exportFolder: folder });
  });
});
