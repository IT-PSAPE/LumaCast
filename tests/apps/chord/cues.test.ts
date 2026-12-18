import { describe, expect, it } from 'vitest';
import { cueAt, moveCues, splitCue, trimCue } from '../../../apps/chord/shared/cue-model';
import type { ChordCue } from '../../../apps/chord/shared/project';

function cue(id: string, startMs: number, endMs: number | null): ChordCue {
  return { id, startMs, endMs, text: id, override: null };
}

describe('lyric timeline edits', () => {
  it('keeps split boundaries exclusive and leaves an invalid split untouched', () => {
    const cues = [cue('a', 0, 2000), cue('b', 3000, null)];
    const split = splitCue(cues, 'a', 1000, () => 'a2');
    expect(split.cues.map(({ id, startMs, endMs }) => [id, startMs, endMs]))
      .toEqual([['a', 0, 1000], ['a2', 1000, 2000], ['b', 3000, null]]);
    expect(cueAt(split.cues, 1000, 5000)?.id).toBe('a2');
    expect(cueAt(split.cues, 2000, 5000)).toBeNull();
    expect(splitCue(cues, 'a', 2000, () => 'unused').cues).toEqual(cues);
  });

  it('preserves group spacing at zero and clamps a trim to the next cue', () => {
    const cues = [cue('a', 1000, 2000), cue('b', 3000, 4000)];
    expect(moveCues(cues, ['a', 'b'], -2500).map(({ startMs, endMs }) => [startMs, endMs]))
      .toEqual([[0, 1000], [2000, 3000]]);
    expect(trimCue(cues, 'a', 'end', 5000, 25)[0].endMs).toBe(3000);
    expect(trimCue(cues, 'a', 'start', 2500, 25)[0].startMs).toBe(1960);
  });
});
