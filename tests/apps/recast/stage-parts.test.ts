import { describe, expect, it } from 'vitest';
import { PART_LIMIT, resultCount, secondsOfEdit, trimOfEdit } from '../../../apps/recast/shared/parts';
import {
  movePart, nextEdge, partsEdit, partToSet, placeInResult, playOn, playStart, putBack, removePart, sectionAt, sectionsOf, shownParts, splitAt, unsplitAt,
} from '../../../apps/recast/renderer/stage/parts';

const frame = 1 / 30;
const whole = [{ start: 0, end: 100 }];
const thirds = [{ start: 0, end: 30 }, { start: 30, end: 40 }, { start: 40, end: 100 }];

describe('splitting', () => {
  it('leaves the length alone, and can be taken back', () => {
    const halves = splitAt(whole, 30, frame)!;
    expect(halves).toEqual([{ start: 0, end: 30 }, { start: 30, end: 100 }]);
    const edit = partsEdit(halves, 100);
    expect(edit).toEqual({ start: undefined, end: undefined, cuts: [{ start: 30, end: 30 }] });
    expect(shownParts(edit, 100)).toEqual(halves);
    expect(secondsOfEdit(edit, 100)).toBe(100);
    expect(trimOfEdit(edit)).toEqual({ start: 0, end: undefined });
    expect(unsplitAt(halves, 30)).toEqual(whole);
    expect(partsEdit(whole, 100).cuts).toBeUndefined();
  });
  it('is not possible at an edge, in something left out, or past the limit', () => {
    const parts = [{ start: 10, end: 20 }, { start: 30, end: 40 }];
    expect([10, 10.01, 20, 25, 39.99, 50].map((time) => splitAt(parts, time, frame))).toEqual([null, null, null, null, null, null]);
    expect(unsplitAt(parts, 20)).toBeNull();
    const many = Array.from({ length: PART_LIMIT }, (_, index) => ({ start: index, end: index + 1 }));
    expect(splitAt(many, 0.5, frame)).toBeNull();
    expect(putBack(many, { start: 30, end: 40 })).toBeNull();
  });
});

describe('removing a part', () => {
  it('is undone by putting back, splits and all, wherever the part was', () => {
    for (const index of [0, 1, 2]) {
      const left = removePart(thirds, index)!;
      expect(left).toHaveLength(2);
      const gap = sectionsOf(left, 100).find(({ kept }) => !kept)!;
      expect(gap).toMatchObject(thirds[index]!);
      expect(putBack(left, gap)).toEqual(thirds);
    }
  });
  it('never takes the last one', () => { expect(removePart(whole, 0)).toBeNull(); });
  it('means the part before a split just made, and what was left out once it is gone', () => {
    // Split at the start and at the end of an interruption, then Remove Part.
    const parts = splitAt(splitAt(whole, 30, frame)!, 40, frame)!;
    const sections = sectionsOf(parts, 100);
    const meant = sections[sectionAt(sections, 40, 'before')]!;
    expect(meant).toMatchObject({ start: 30, end: 40, kept: true });
    expect(sections[sectionAt(sections, 40, 'after')]).toMatchObject({ start: 40, end: 100 });
    const after = sectionsOf(removePart(parts, meant.index)!, 100);
    expect(after[sectionAt(after, 40, 'before')]).toMatchObject({ start: 30, end: 40, kept: false });
  });
});

describe('moving the ends of parts', () => {
  it('stops at the part next to it and leaves one picture', () => {
    expect(movePart(thirds, 1, 'start', 5, 100, frame)[1]).toEqual({ start: 30, end: 40 });
    expect(movePart(thirds, 1, 'end', 70, 100, frame)[1]).toEqual({ start: 30, end: 40 });
    expect(movePart(thirds, 0, 'end', 25, 100, frame)).toEqual([{ start: 0, end: 25 }, ...thirds.slice(1)]);
    expect(movePart(thirds, 1, 'start', 90, 100, frame)[1]!.start).toBeCloseTo(40 - frame);
  });
  it('sets the nearest part from the playhead across what is left out', () => {
    const parts = [{ start: 10, end: 20 }, { start: 40, end: 50 }];
    expect([5, 15, 30, 45, 60].map((time) => partToSet(parts, 'start', time))).toEqual([0, 0, 1, 1, null]);
    expect([5, 15, 30, 45, 60].map((time) => partToSet(parts, 'end', time))).toEqual([null, 0, 0, 1, 1]);
    expect(partToSet(whole, 'start', 100)).toBe(0);
  });
  it('finds the edges to jump to', () => {
    expect([nextEdge(thirds, 5, 1), nextEdge(thirds, 30, 1), nextEdge(thirds, 30, -1), nextEdge(thirds, 100, 1)]).toEqual([30, 40, 0, null]);
  });
});

describe('playing', () => {
  const parts = [{ start: 10, end: 20 }, { start: 40, end: 50 }];
  it('skips what is left out and ends after the last part', () => {
    expect([0, 15, 20, 30, 45, 50].map((time) => playOn(parts, time))).toEqual([10, 15, 40, 40, 45, null]);
    expect(playStart(parts, 25)).toBe(40);
    expect(playStart(parts, 50)).toBe(10);
  });
  it('fades over the whole result, or in every part kept apart', () => {
    expect(placeInResult(parts, 42, false)).toEqual({ time: 12, kept: { start: 0, end: 20 } });
    expect(placeInResult(parts, 42, true)).toEqual({ time: 42, kept: { start: 40, end: 50 } });
  });
});

it('counts a file for every part only when they are kept apart', () => {
  const { cuts } = partsEdit(thirds, 100);
  expect([resultCount({ cuts }, 100), resultCount({ cuts, separate: true }, 100), resultCount({ separate: true }, 100)]).toEqual([1, 3, 1]);
});
