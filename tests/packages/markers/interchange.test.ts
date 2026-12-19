import { describe, expect, it } from 'vitest';
import { detectCueFormat, formatCues, parseCues } from '../../../packages/markers/src/index';

describe('cue interchange', () => {
  it('applies LRC offsets and preserves repeated lyrics through CSV', () => {
    const lrc = '[offset:-500]\n[00:01.00][00:03.00]Hello, "world"';
    expect(detectCueFormat(lrc, 'lyrics.lrc')).toBe('lrc');
    const parsed = parseCues(lrc, 'lrc');
    expect(parsed.cues.map(({ startMs, text }) => [startMs, text]))
      .toEqual([[500, 'Hello, "world"'], [2500, 'Hello, "world"']]);
    expect(parseCues(formatCues(parsed.cues, 'csv'), 'csv')).toEqual(parsed);
  });

  it('skips malformed captions and derives missing SRT end times', () => {
    const parsed = parseCues('1\nnot a timing line\n\n2\n00:00:02,000 --> 00:00:03,000\nSecond', 'srt');
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.cues).toEqual([{ order: 1, startMs: 2000, endMs: 3000, text: 'Second' }]);
    const cues = [
      { order: 1, startMs: 0, endMs: null, text: 'First' },
      { order: 2, startMs: 2000, endMs: null, text: 'Second' },
    ];
    expect(parseCues(formatCues(cues, 'srt'), 'srt').cues.map(({ endMs }) => endMs)).toEqual([2000, 6000]);
  });
});
