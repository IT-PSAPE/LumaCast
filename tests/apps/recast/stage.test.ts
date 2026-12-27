import { describe, expect, it } from 'vitest';
import {
  addFrame, addLoaded, allLoaded, clampView, coarseFirst, handleWidth, hasFrame, keptBox, nearestFrame, peakBetween, showsTenths, slotsFor, smallestView, spanOfSlots, stepView, timeToX, viewHolding, xToTime, type Frame, type Loaded,
} from '../../../apps/recast/renderer/stage/view';
import { isTrimValid, loudnessAt, moveEdge, spokenTime, timeForKey, trimEdit, trimOf } from '../../../apps/recast/renderer/stage/trim';
import { playStart } from '../../../apps/recast/renderer/stage/parts';
import { cropOfSource, cropOnScreen, fitInto, handleSizes, lightExponent, lookFilter } from '../../../apps/recast/renderer/stage/look';
import { columnWidths, columnsInView, rowsInView, setRun } from '../../../apps/recast/renderer/stage/windowing';
import { pictureEdge } from '../../../apps/recast/renderer/stage/useStill';

describe('the part of a file the timeline shows', () => {
  it('stays inside the file and never closer than two seconds', () => {
    expect(clampView({ start: -5, end: 20 }, 100)).toEqual({ start: 0, end: 25 });
    expect(clampView({ start: 95, end: 115 }, 100)).toEqual({ start: 80, end: 100 });
    expect(clampView({ start: 50, end: 50.5 }, 100)).toEqual({ start: 50, end: 52 });
    expect(clampView({ start: 0, end: 500 }, 100)).toEqual({ start: 0, end: 100 });
  });

  it('allows ten frames of a very short file, and all of a shorter one', () => {
    expect(smallestView(1)).toBeCloseTo(1 / 3);
    expect(smallestView(0.1)).toBe(0.1);
    expect(smallestView(3600)).toBe(2);
  });

  it('moves to a time outside it and keeps still for one inside', () => {
    const view = { start: 100, end: 200 };
    expect(viewHolding(view, 150, 1000)).toBe(view);
    expect(viewHolding(view, 500, 1000)).toEqual({ start: 450, end: 550 });
    expect(viewHolding(view, 990, 1000)).toEqual({ start: 900, end: 1000 });
  });

  it('moves by keys without turning inside out', () => {
    expect(stepView({ start: 0, end: 100 }, 'end', -1, 1000)).toEqual({ start: 0, end: 90 });
    expect(stepView({ start: 0, end: 2 }, 'start', 5, 1000)).toEqual({ start: 0, end: 2 });
    expect(stepView({ start: 0, end: 100 }, 'all', -1, 1000)).toEqual({ start: 0, end: 100 });
  });

  it('turns time into pixels and back', () => {
    const view = { start: 50, end: 150 };
    expect(timeToX(100, view, 800)).toBe(400);
    expect(xToTime(400, view, 800)).toBe(100);
    expect(xToTime(-20, view, 800)).toBe(50);
    expect(xToTime(9000, view, 800)).toBe(150);
  });

  it('reads tenths only when close', () => {
    expect(showsTenths({ start: 330, end: 790 })).toBe(true);
    expect(showsTenths({ start: 0, end: 6720 })).toBe(false);
  });
});

describe('the box round the kept part', () => {
  const view = { start: 100, end: 200 };
  it('has both handles when both ends are in view', () => {
    expect(keptBox({ start: 120, end: 180 }, view, 1000)).toEqual({ left: 200, right: 800, hasLeft: true, hasRight: true });
  });
  it('runs off the side an end is beyond', () => {
    const box = keptBox({ start: 10, end: 150 }, view, 1000);
    expect(box).toMatchObject({ hasLeft: false, hasRight: true, right: 500 });
    expect(box.left).toBeLessThan(0);
  });
  it('is out of sight when all of it is', () => {
    const box = keptBox({ start: 10, end: 50 }, view, 1000);
    expect(box).toMatchObject({ hasLeft: false, hasRight: false });
    expect(box.right).toBeLessThanOrEqual(0);
  });
  it('leaves room for two handles, also against the edge', () => {
    const box = keptBox({ start: 150, end: 150.1 }, view, 1000);
    expect(box.left).toBeCloseTo(500.5 - handleWidth);
    expect(box.right).toBeCloseTo(500.5 + handleWidth);
    expect(keptBox({ start: 100, end: 100.1 }, view, 1000)).toMatchObject({ left: 0, right: handleWidth * 2 });
  });
  it('spans the wrong way round too', () => {
    expect(keptBox({ start: 180, end: 120 }, view, 1000)).toMatchObject({ left: 200, right: 800 });
  });
});

describe('frames and sound along the timeline', () => {
  it('fixes pieces to the file, so moving along slides them', () => {
    const one = slotsFor({ start: 0, end: 100 }, 1000, 100, 1000);
    const two = slotsFor({ start: 5, end: 105 }, 1000, 100, 1000);
    expect(one).toHaveLength(10);
    expect(one[1]).toEqual({ index: 1, left: 100, time: 15 });
    expect(two[1]).toEqual({ index: 1, left: 50, time: 15 });
    expect(two).toHaveLength(11);
    expect(spanOfSlots(two, { start: 5, end: 105 }, 1000, 100, 1000)).toEqual({ start: 0, end: 110 });
  });
  it('stops at the end of the file', () => {
    const view = { start: 0, end: 95 };
    const slots = slotsFor(view, 950, 100, 95);
    expect(slots).toHaveLength(10);
    expect(slots[9]!.time).toBe(95);
    expect(spanOfSlots(slots, view, 950, 100, 95).end).toBe(95);
    expect(slotsFor(view, 0, 100, 95)).toEqual([]);
  });
  it('picks the closest frame it has', () => {
    const frames = [1, 5, 9].map((time) => ({ time, source: String(time), span: 4 }));
    expect(nearestFrame([], 3)).toBe(-1);
    expect([-1, 2.9, 3.1, 7.5, 50].map((time) => nearestFrame(frames, time))).toEqual([0, 0, 1, 2, 2]);
  });
  it('asks for pictures all over first, each once', () => {
    expect(coarseFirst(7)).toEqual([0, 4, 2, 6, 1, 3, 5]);
    expect(coarseFirst(1)).toEqual([0]);
    expect(coarseFirst(0)).toEqual([]);
  });
  it('keeps pictures in order and those of the whole file over the rest', () => {
    const at = (time: number, whole = false): Frame => ({ time, source: 'x', span: 1, whole });
    const frames = [at(5), at(1, true), at(9, true), at(3)].reduce<Frame[]>((known, frame) => addFrame(known, frame, 4), []);
    expect(frames.map(({ time }) => time)).toEqual([1, 3, 5, 9]);
    expect(addFrame(frames, { ...at(3), source: 'new' }, 4)[1]!.source).toBe('new');
    expect(addFrame(frames, at(8), 4).map(({ time }) => time)).toEqual([1, 5, 8, 9]);
  });
  it('does not settle for a picture from a wider view', () => {
    const frames: Frame[] = [{ time: 10, source: 'x', span: 2 }];
    expect(hasFrame(frames, 10.4, 2)).toBe(true);
    expect(hasFrame(frames, 10.6, 2)).toBe(false);
    expect(hasFrame(frames, 10, 1)).toBe(false);
    expect(hasFrame(frames, 10, 8)).toBe(true);
  });
  it('forgets old closer looks but never the whole file, whenever it lands', () => {
    let loaded: Loaded<number> = { close: [] };
    for (let part = 1; part < 6; part++) loaded = addLoaded(loaded, part, false, 3);
    expect(allLoaded(loaded)).toEqual([3, 4, 5]);
    expect(allLoaded(addLoaded(loaded, 0, true, 3))).toEqual([0, 3, 4, 5]);
  });
  it('reads the loudest point from the finest part', () => {
    const whole = { start: 0, end: 100, peaks: [0.1, 0.9] };
    const close = { start: 0, end: 10, peaks: [0.2, 0.3, 0.4, 0.5, 0.6] };
    expect(peakBetween([whole, close], 2, 4)).toBe(0.3);
    expect(peakBetween([whole, close], 0, 6)).toBe(0.4);
    expect(peakBetween([whole, close], 60, 62)).toBe(0.9);
    expect(peakBetween([], 0, 1)).toBe(0);
  });
});

describe('the kept part', () => {
  it('leaves an untouched file untouched', () => {
    expect(trimOf({}, 60)).toEqual({ start: 0, end: 60 });
    expect(trimEdit({ start: 0, end: 60 }, 60)).toEqual({ start: undefined, end: undefined });
    expect(trimEdit({ start: 3, end: 50 }, 60)).toEqual({ start: 3, end: 50 });
  });
  it('does not let a dragged end cross the other', () => {
    const next = moveEdge({ start: 10, end: 20 }, 'start', 40, 60);
    expect(isTrimValid(next)).toBe(true);
    expect(next.start).toBeCloseTo(20 - 1 / 30);
    expect(moveEdge({ start: 10, end: 20 }, 'end', -4, 60).end).toBeCloseTo(10 + 1 / 30);
  });
  it('lets a typed mistake be dragged right again', () => {
    expect(moveEdge({ start: 30, end: 20 }, 'end', 45, 60)).toEqual({ start: 30, end: 45 });
    expect(moveEdge({ start: 30, end: 20 }, 'start', 5, 60)).toEqual({ start: 5, end: 20 });
  });
  it('plays from the playhead inside it and from the start otherwise', () => {
    const kept = { start: 10, end: 20 };
    expect([5, 10, 15, 20, 30].map((time) => playStart([kept], time))).toEqual([10, 10, 15, 10, 10]);
  });
  it('steps by a frame, by a second, and to the ends', () => {
    const range = { start: 0, end: 60 };
    expect(timeForKey('ArrowRight', false, 1, range)).toBeCloseTo(1 + 1 / 30);
    expect(timeForKey('ArrowRight', false, 1, range, 25)).toBeCloseTo(1.04);
    expect(timeForKey('ArrowLeft', true, 10, range)).toBe(9);
    expect(timeForKey('ArrowLeft', true, 0.5, range)).toBe(0);
    expect(timeForKey('End', false, 1, range)).toBe(60);
    expect(timeForKey('a', false, 1, range)).toBeNull();
  });
  it('previews volume and fades in the time of the result', () => {
    const kept = { start: 10, end: 30 };
    expect(loudnessAt(20, kept, 1, {})).toBe(1);
    expect(loudnessAt(20, kept, 1, { gain: 6 })).toBeCloseTo(1.995, 2);
    expect(loudnessAt(10, kept, 1, { fadeIn: 2 })).toBe(0);
    expect(loudnessAt(11, kept, 1, { fadeIn: 2 })).toBe(0.5);
    expect(loudnessAt(12, kept, 2, { fadeIn: 2 })).toBe(0.5);
    expect(loudnessAt(29, kept, 1, { fadeOut: 4 })).toBe(0.25);
  });
  it('is spoken in words', () => {
    expect(spokenTime(5343.6)).toBe('1 hour 29 minutes 3.6 seconds');
    expect(spokenTime(61)).toBe('1 minute 1 second');
    expect(spokenTime(0)).toBe('0 seconds');
    expect(spokenTime(3600)).toBe('1 hour');
  });
});

describe('the picture on screen', () => {
  const source = { width: 400, height: 200 };
  const crop = { x: 10, y: 20, width: 100, height: 50 };
  it('comes back to the same crop whichever way it is turned', () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const mirrored of [false, true]) expect(cropOfSource(cropOnScreen(crop, source, rotation, mirrored), source, rotation, mirrored)).toEqual(crop);
    }
    expect(cropOnScreen(crop, source, 0, true)).toEqual({ x: 290, y: 20, width: 100, height: 50 });
    expect(cropOnScreen(crop, source, 90)).toEqual({ x: 130, y: 10, width: 50, height: 100 });
  });
  it('fits its room', () => {
    expect(fitInto(source, { width: 100, height: 100 })).toEqual({ width: 100, height: 50 });
    expect(fitInto({ width: 0, height: 0 }, { width: 100, height: 100 })).toEqual({ width: 0, height: 0 });
  });
  it('is coloured like the export', () => {
    expect(lookFilter({}, 'a')).toBeUndefined();
    expect(lookFilter({ light: 10, contrast: 100, saturation: -50 }, 'a')).toBe('url(#a) contrast(2) saturate(0.5)');
    expect([lightExponent(100), lightExponent(-100)]).toEqual([0.5, 2]);
  });
  it('is asked for in steps', () => {
    expect(pictureEdge(700, 2)).toBe(1536);
    expect(pictureEdge(701, 2)).toBe(1536);
    expect(pictureEdge(9000, 2)).toBe(4096);
  });
});

describe('long lists', () => {
  it('draws only what is in view', () => {
    expect(rowsInView(0, 400, 100, 5000)).toEqual({ first: 0, last: 5 });
    expect(rowsInView(1000, 400, 100, 5000)).toEqual({ first: 9, last: 15 });
    expect(rowsInView(499_900, 400, 100, 5000)).toEqual({ first: 4998, last: 5000 });
    expect(columnsInView([0, 100, 200, 300, 400], 150, 100)).toEqual({ first: 1, last: 3 });
  });
  it('fills the room with columns and scrolls when there are too many', () => {
    const widths = columnWidths([{ name: 'Item' }, { name: 'Place' }], [['Extension lead, 10 m', 'Hall']], 1000);
    expect(widths[0]).toBeGreaterThan(widths[1]!);
    expect(widths[0]! + widths[1]!).toBeLessThanOrEqual(1000);
    expect(columnWidths(Array.from({ length: 30 }, () => ({ name: 'A' })), [], 1000).every((width) => width === 96)).toBe(true);
  });
  it('leaves out or brings back a run', () => {
    expect(setRun([9], 6, 3, false)).toEqual([3, 4, 5, 6, 9]);
    expect(setRun([3, 4, 5, 9], 4, 9, true)).toEqual([3]);
  });
});

describe('the handles of a crop', () => {
  const sizes = (width: number, height: number) => Object.fromEntries(Object.entries(handleSizes(width, height)).map(([name, value]) => [name, parseFloat(value)])) as Record<string, number>;
  it('are as designed on a picture of ordinary size', () => {
    expect(sizes(810, 455)).toEqual({ '--thick': 4, '--corner': 22, '--across': 28, '--down': 28, '--inside': 16, '--grip': 20, '--corner-grip': 28 });
  });
  it('leave most of each side and the middle free on a small one', () => {
    for (const [width, height] of [[94, 51], [213, 120], [40, 300], [24, 24]] as const) {
      const size = sizes(width, height);
      expect(size['--corner']! * 2 + size['--across']!).toBeLessThan(width * 0.75);
      expect(size['--corner']! * 2 + size['--down']!).toBeLessThan(height * 0.75);
      expect((size['--corner-grip']! - 8) * 2).toBeLessThan(Math.min(width, height) * 0.7);
    }
  });
});
