import { describe, expect, it } from 'vitest';
import { trimClampReason } from '../../../../../../apps/chord/renderer/features/timeline/trim-feedback';
import type { ChordCue } from '../../../../../../apps/chord/shared/project';

function cue(id: string, startMs: number, endMs: number | null = null): ChordCue {
  return { id, startMs, endMs, text: id, override: null };
}

const cues = [cue('a', 1000, 2000), cue('b', 2500)];

describe('trimClampReason', () => {
  it('explains an end trim stopped by the next cue', () => {
    expect(trimClampReason(cues, 'a', 'end', 3000, 30)).toBe("Can't extend past next cue");
  });

  it('is silent when the edge reaches the requested time', () => {
    expect(trimClampReason(cues, 'a', 'end', 2400, 30)).toBeNull();
    expect(trimClampReason(cues, 'a', 'start', 500, 30)).toBeNull();
  });

  it('explains a trim that would leave less than one frame', () => {
    expect(trimClampReason(cues, 'a', 'end', 1000, 30)).toBe('A cue must last at least one frame');
    expect(trimClampReason(cues, 'a', 'start', 5000, 30)).toBe('A cue must last at least one frame');
  });

  it('explains a start trim stopped at zero', () => {
    expect(trimClampReason(cues, 'a', 'start', -400, 30)).toBe("Can't extend before 0:00");
  });

  it('ignores an unknown cue', () => {
    expect(trimClampReason(cues, 'missing', 'end', 3000, 30)).toBeNull();
  });
});
