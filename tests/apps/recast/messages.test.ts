import { describe, expect, it } from 'vitest';
import type { FileInfo } from '../../../apps/recast/shared/api';
import { exportLabel, fileSize, openQuestion, problemWords, removeQuestion, timeLeft } from '../../../apps/recast/renderer/messages';
import { createLabel, spokenStatus, statusOf } from '../../../apps/recast/renderer/status';
import type { Run } from '../../../apps/recast/renderer/store';

const file: FileInfo = { id: 'a', name: 'opening-night.mov', bytes: 1, extension: 'mov', kind: 'video', playable: true };
const run = (more: Partial<Run> = {}): Run => ({
  phase: 'running', kind: 'video', format: 'mp4', targets: ['a', 'b', 'c'], again: false, working: ['b'], current: 'b', fraction: 0.52, secondsLeft: 540,
  saved: [], failed: [], left: [], stopped: false, folder: 'Movies', ...more,
});
const saved = (...ids: string[]) => ids.map((id) => ({ id, name: `${id}.mp4`, bytes: 1e9, files: 1 }));
const status = (value: Run, short = false) => statusOf(value, { nameOf: (id) => `${id}.mov`, sizeText: () => '1.9 GB', platform: 'darwin', short });
const labels = (value: Run) => status(value).actions.map((action) => action.label);

describe('words about files', () => {
  it('counts the other files that can still be exported', () => {
    const moved = { ...file, problem: { code: 'moved' as const } };
    expect(problemWords(moved)!.text).toBe('Find it again, or remove it.');
    expect(problemWords(moved, 1)!.text).toContain('The other one can still be exported.');
    expect(problemWords(moved, 2)!.text).toContain('The other two can still be exported.');
  });
  it('says when FFmpeg is still missing', () => {
    expect(problemWords({ ...file, problem: { code: 'needs-ffmpeg' } }, 0, 'still-missing')!.text).toMatch(/^FFmpeg was not found/);
  });
  it('has nothing to say about a good file', () => { expect(problemWords(file)).toBeNull(); });
  it('names what is lost', () => {
    expect(removeQuestion('a.jpg', true).text).toBe('Its crop and other changes will be lost. The original stays on your disk.');
    expect(openQuestion('picture', 2).text).toContain('2 pictures');
  });
  it('writes the size of a file with one more figure', () => {
    expect([18.4e6, 6.1e9, 512e6, 48_000, 300].map(fileSize)).toEqual(['18.4 MB', '6.1 GB', '512 MB', '48 KB', '300 bytes']);
  });
});

describe('words about an export', () => {
  it('labels the button by count and kind', () => {
    expect([exportLabel('video', 1), exportLabel('video', 3), exportLabel('pdf', 2), exportLabel('data', 2), exportLabel('sound', 4, true)])
      .toEqual(['Export', 'Export 3 Videos', 'Export 2 PDFs', 'Export 2 Tables', 'Export 4']);
    expect([createLabel('zip', 5), createLabel('gz', 5), createLabel('gz', 1)]).toEqual(['Create ZIP', 'Create 5 GZIP Files', 'Create GZIP File']);
  });
  it('rounds the time that is left', () => {
    expect([timeLeft(undefined), timeLeft(12), timeLeft(60), timeLeft(360), timeLeft(7200)])
      .toEqual(['', 'about 15 seconds left', 'about 1 minute left', 'about 6 minutes left', 'about 2 hours left']);
  });
  it('says how far it is', () => {
    expect(status(run())).toMatchObject({ title: 'Exporting video 2 of 3', text: '52%, about 9 minutes left' });
    expect(status(run({ divided: true })).title).toBe('Exporting file 2 of 3');
    expect(status(run({ targets: ['a'], fraction: 0.38, secondsLeft: 360 }))).toMatchObject({ title: 'Exporting 38%', text: 'About 6 minutes left' });
    expect(status(run({ targets: ['c'], again: true })).title).toBe('Trying c.mov again');
    expect(status(run({ kind: 'archive', format: 'zip' })).title).toBe('Creating ZIP 52%');
    expect(status(run({ phase: 'stopping' }))).toMatchObject({ title: 'Stopping…', actions: [{ disabled: true }] });
  });
  it('says what is ready', () => {
    expect(status(run({ phase: 'ended', saved: saved('a') }))).toMatchObject({ title: 'a.mp4 is ready', text: '1.9 GB, in Movies' });
    expect(status(run({ phase: 'ended', saved: saved('a', 'b', 'c') })).title).toBe('3 videos are ready');
    expect(status(run({ phase: 'ended', kind: 'pdf', format: 'png', saved: [{ id: 'a', name: 'a', bytes: 1, files: 8 }] })).title).toBe('8 pictures are ready');
  });
  it('offers the rest after a stop', () => {
    expect(status(run({ phase: 'ended', saved: [{ ...saved('a')[0]!, files: 3 }, ...saved('b')] })).title).toBe('4 videos are ready');
    const stopped = run({ phase: 'ended', stopped: true, saved: saved('a'), left: ['b', 'c'] });
    expect(status(stopped)).toMatchObject({ title: 'Export stopped, 1 video saved', text: '2 are left' });
    expect(labels(stopped)).toEqual(['Back to Editing', 'Show in Finder', 'Export 2 Videos']);
  });
  it('offers what can help after a failure', () => {
    const failed = (problem: 'disk-full' | 'folder' | 'took-too-long') => run({ phase: 'ended', saved: saved('a', 'b'), failed: [{ id: 'c', problem }] });
    expect(status(failed('disk-full')).title).toBe('2 videos are ready, 1 could not be exported');
    expect(status(failed('disk-full'), true).title).toBe('2 saved, 1 could not be exported');
    expect(labels(failed('disk-full'))).toEqual(['Back to Editing', 'Show in Finder', 'Choose Folder', 'Try Again']);
    expect(labels(failed('folder')).at(-1)).toBe('Choose Folder');
    expect(labels(failed('took-too-long')).at(-1)).toBe('Back to Editing');
    expect(status(run({ phase: 'ended', failed: ['a', 'b', 'c'].map((id) => ({ id, problem: 'folder' as const })) })).title).toBe('None of the 3 videos could be exported');
    expect(status(run({ phase: 'ended', kind: 'archive', format: 'zip', failed: [{ id: 'b', problem: 'moved' }] })).text).toBe('b.mov has moved. Remove it, then try again.');
  });
  it('gives the reason of the file on screen when files failed for different ones', () => {
    const of = (failed: Run['failed'], selected?: string) => statusOf(run({ phase: 'ended', kind: 'picture', saved: saved('a'), failed }), { nameOf: (id) => `${id}.png`, sizeText: () => '', platform: 'darwin', selected });
    const two: Run['failed'] = [{ id: 'b', problem: 'size-unreachable' }, { id: 'c', problem: 'disk-full' }];
    expect(of(two, 'c').text).toBe('The disk is full.');
    expect(of(two, 'c').actions.map(({ action }) => action)).toContain('folder');
    // A file that was saved has none, so the first failure speaks.
    expect(of(two, 'a').text).toBe('b.png: It cannot be made that small. Try a larger size.');
    expect(of([two[1]!, { id: 'b', problem: 'disk-full' }], 'b').text).toBe('The disk is full.');
  });
  it('names the format a picture is too large for', () => {
    const failed = run({ phase: 'ended', kind: 'picture', format: 'webp', failed: [{ id: 'c', problem: 'too-large-for-format' }] });
    expect(status(failed).text).toBe('This picture is too large for WebP. Try another format.');
    expect(labels(failed).at(-1)).toBe('Back to Editing');
  });
  it('does not offer to try again first when files have moved', () => {
    const failed = run({ phase: 'ended', saved: saved('a'), failed: [{ id: 'c', problem: 'moved' }] });
    expect(labels(failed)).toEqual(['Try Again', 'Show in Finder', 'Back to Editing']);
    expect(labels({ ...failed, failed: [...failed.failed, { id: 'b', problem: 'other' }] }).at(-1)).toBe('Try Again');
    expect(labels(run({ phase: 'ended', kind: 'archive', format: 'zip', failed: [{ id: 'b', problem: 'moved' }] })).at(-1)).toBe('Try Again');
  });
  it('counts GZIP files the same whether or not some failed', () => {
    const gzip = run({ phase: 'ended', kind: 'archive', format: 'gz', saved: saved('a', 'b') });
    expect(status(gzip).title).toBe('2 files are ready');
    expect(status({ ...gzip, failed: [{ id: 'c', problem: 'moved' }] }).title).toBe('2 files are ready, 1 could not be exported');
  });
  it('speaks in quarters, not at every percent', () => {
    const say = (fraction: number) => { const value = run({ fraction }); return spokenStatus(value, status(value)); };
    expect([say(0.1), say(0.5), say(0.6)]).toEqual(['Exporting video 2 of 3', 'Exporting video 2 of 3, 50% done', 'Exporting video 2 of 3, 50% done']);
  });
});
