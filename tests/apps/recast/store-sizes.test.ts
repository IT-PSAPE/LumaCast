import { describe, expect, it } from 'vitest';
import type { QualityCurve } from '@lumacast/media-model';
import type { FileInfo, VideoChoices } from '../../../apps/recast/shared/api';
import { firstChoices } from '../../../apps/recast/renderer/choices';
import { measureKey, playedTotal, qualityForTotal, sampleOf, secondsOf, soundRate, spreadTotal, weightOf } from '../../../apps/recast/renderer/sizes';
import { newItem } from '../../../apps/recast/renderer/store';

const video = (id: string, more: Partial<FileInfo> = {}) => newItem({ id, name: id, bytes: 1e9, extension: 'mov', kind: 'video', width: 1000, height: 500, duration: 100, hasAudio: false, playable: true, ...more });
const curve = { points: [{ level: 18, bitsPerSecond: 8e6, score: 99 }, { level: 40, bitsPerSecond: 1e6, score: 50 }] } as QualityCurve;
const choices: VideoChoices = { ...firstChoices.video, quality: 100 };

describe('sizes', () => {
  it('shares by length as it plays and by the pixels that are kept', () => {
    expect(weightOf({ ...video('a'), edit: { start: 10, end: 50, speed: 2 } })).toBeCloseTo(20);
    expect(weightOf({ ...newItem({ id: 'p', name: 'p', bytes: 1, extension: 'png', kind: 'picture', width: 100, height: 100, playable: false }), edit: { crop: { x: 0, y: 0, width: 50, height: 10 } } })).toBe(500);
  });
  it('takes a file whole while its end is before its start', () => {
    expect(secondsOf({ ...video('a'), edit: { start: 50, end: 10 } })).toBe(100);
  });
  it('counts only the parts that are kept, and measures again only when they change', () => {
    const cut = { ...video('a'), edit: { cuts: [{ start: 10, end: 40 }, { start: 60, end: 60 }], speed: 2 } };
    expect(secondsOf(cut)).toBeCloseTo(35);
    expect(secondsOf({ ...cut, edit: { ...cut.edit, end: 60 } })).toBe(100);
    const split = { ...video('a'), edit: { cuts: [{ start: 60, end: 60 }] } };
    expect(measureKey(split, choices, '')).toBe(measureKey(video('a'), choices, ''));
    // Kept apart, each half is encoded anew where one video would keep the source's picture.
    expect(measureKey({ ...split, edit: { ...split.edit, separate: true } }, choices, '')).not.toBe(measureKey(split, choices, ''));
    expect(measureKey({ ...cut, edit: { ...cut.edit, separate: true } }, choices, '')).toBe(measureKey(cut, choices, ''));
    expect(measureKey(cut, choices, '')).not.toBe(measureKey({ ...cut, edit: { speed: 2 } }, choices, ''));
  });
  it('measures the file on screen and a few spread over the rest', () => {
    const items = Array.from({ length: 200 }, (_, index) => video(String(index)));
    const sample = sampleOf(items, '7', 3).map((item) => item.file.id);
    expect(sample[0]).toBe('7');
    expect(new Set(sample).size).toBe(3);
    expect(sampleOf(items.slice(0, 2), '0', 8)).toHaveLength(2);
  });
  it('takes unmeasured files to be like the measured ones', () => {
    const items = [video('a'), video('b', { duration: 300 })];
    expect(spreadTotal(items, new Map([['a', 10]]))).toBeCloseTo(40);
    expect(spreadTotal(items, new Map())).toBeNull();
  });
  it('counts every sound track of a video and one for a sound format', () => {
    const silent = video('a');
    const three = video('a', { hasAudio: true, audioTracks: 3 });
    const curves = new Map([['a', { item: silent, curve }]]);
    const extra = playedTotal([three], choices, 100, curves)! - playedTotal([silent], choices, 100, curves)!;
    expect(extra).toBeCloseTo(soundRate(choices, 100) * 125 * 100 * 3, -1);
    const mp3 = { ...choices, format: 'mp3' as const };
    expect(playedTotal([three], mp3, 100, new Map())).toBeCloseTo(soundRate(mp3, 100) * 125 * 100, -1);
  });
  it('does not know a video before it is measured', () => { expect(playedTotal([video('a')], choices, 75, new Map())).toBeNull(); });
  it('does not hold a busy part to the average size of a small file', () => {
    const small = video('a', { bytes: 5e6 });
    const at = (alreadySmall: boolean) => playedTotal([small], choices, 100, new Map([['a', { item: small, curve: { ...curve, alreadySmall } }]]));
    expect(at(true)).toBe(at(false));
  });
  it('counts the cover a sound keeps, where the format can hold one', () => {
    const song = video('a', { hasAudio: true, coverBytes: 3e5 });
    const without = { ...song, edit: { ...song.edit, keepCover: false } };
    const total = (item: typeof song, format: 'mp3' | 'ogg') => playedTotal([item], { ...choices, format } as typeof choices, 75, new Map())!;
    expect(total(song, 'mp3') - total(without, 'mp3')).toBeCloseTo(3e5, -1);
    expect(total(song, 'ogg')).toBe(total(without, 'ogg'));
  });
  it('finds the quality for a typed size without going over it', () => {
    const sizeAt = (quality: number) => quality * 10;
    expect(qualityForTotal(505, sizeAt)).toEqual({ quality: 50, reachable: true, smallest: 10 });
    expect(qualityForTotal(5, sizeAt)).toEqual({ quality: 1, reachable: false, smallest: 10 });
    expect(qualityForTotal(9999, sizeAt).quality).toBe(100);
  });
  it('measures a video again for a crop but not for the slider', () => {
    const item = video('a');
    expect(measureKey(item, { ...choices, quality: 3 }, '')).toBe(measureKey(item, choices, ''));
    expect(measureKey({ ...item, edit: { crop: { x: 0, y: 0, width: 5, height: 5 } } }, choices, '')).not.toBe(measureKey(item, choices, ''));
  });
});
