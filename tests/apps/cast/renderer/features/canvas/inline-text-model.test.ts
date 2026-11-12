import { describe, expect, it } from 'vitest';
import type { RichBody, RichRange } from '@lumacast/composition';
import {
  blockLength,
  rangesEqual,
  splitBlockAt,
} from '../../../../../../apps/cast/renderer/features/canvas/inline-text-model';

const range = (sb: number, so: number, eb: number, eo: number): RichRange => ({ start: { block: sb, offset: so }, end: { block: eb, offset: eo } });

describe('inline-text-model', () => {
  it('rangesEqual compares positions and treats null as unequal to a range', () => {
    expect(rangesEqual(null, null)).toBe(true);
    expect(rangesEqual(range(0, 1, 0, 2), range(0, 1, 0, 2))).toBe(true);
    expect(rangesEqual(range(0, 1, 0, 2), range(0, 1, 1, 2))).toBe(false);
    expect(rangesEqual(range(0, 0, 0, 0), null)).toBe(false);
  });

  it('blockLength sums run text and is 0 for a missing block', () => {
    expect(blockLength({ runs: [{ text: 'ab' }, { text: 'cde' }], indent: 0 })).toBe(5);
    expect(blockLength(undefined)).toBe(0);
  });

  it('splitBlockAt splits a run mid-text, keeping run styling and list type', () => {
    const body: RichBody = [
      { runs: [{ text: 'ab', weight: 700 }, { text: 'cd' }], indent: 0, listType: 'bullet' },
      { runs: [{ text: 'z' }], indent: 0 },
    ];
    const next = splitBlockAt(body, { block: 0, offset: 1 });
    expect(next).toHaveLength(3);
    expect(next[0]).toEqual({ runs: [{ text: 'a', weight: 700 }], indent: 0, listType: 'bullet' });
    expect(next[1]).toEqual({ runs: [{ text: 'b', weight: 700 }, { text: 'cd' }], indent: 0, listType: 'bullet' });
    expect(next[2]).toBe(body[1]);
  });

  it('splitBlockAt at the end yields an empty trailing block', () => {
    const next = splitBlockAt([{ runs: [{ text: 'ab' }], indent: 0 }], { block: 0, offset: 2 });
    expect(next[1].runs).toEqual([{ text: '' }]);
  });
});
