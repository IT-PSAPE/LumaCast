import { beforeEach, describe, expect, it } from 'vitest';
import { keyboardEditFor, runKeyboardEdit, snapStop } from '../../../../../../apps/chord/renderer/features/timeline/keyboard-edit';
import { useTimelineAnnouncement } from '../../../../../../apps/chord/renderer/features/timeline/announcer';
import { useChordStore } from '../../../../../../apps/chord/renderer/store';
import { createEmptyProject } from '../../../../../../apps/chord/shared/project-schema';
import type { ChordCue } from '../../../../../../apps/chord/shared/project';

const cue = (id: string, startMs: number, endMs: number | null = null): ChordCue => ({ id, startMs, endMs, text: id, override: null });
const FRAME = 1000 / 30; // 33.33ms

function load(cues: ChordCue[], selection: string[], playheadMs = 99_000) {
  const project = { ...createEmptyProject('2026-01-01T00:00:00.000Z', 'kb'), cues };
  useChordStore.getState().loadDocument({ project, path: null });
  useChordStore.getState().select(selection);
  useChordStore.getState().seek(playheadMs);
}
const cues = () => useChordStore.getState().document.project.cues;
const message = () => useTimelineAnnouncement.getState().message;
const at = (id: string) => cues().find((c) => c.id === id)!;

describe('keyboardEditFor', () => {
  const base = { altKey: false, shiftKey: false, ctrlKey: false, metaKey: false };
  it('maps modifiers to edits', () => {
    expect(keyboardEditFor({ ...base, altKey: true })).toBe('move');
    expect(keyboardEditFor({ ...base, altKey: true, shiftKey: true })).toBe('trim-end');
    expect(keyboardEditFor({ ...base, altKey: true, ctrlKey: true })).toBe('trim-start');
  });
  it('leaves plain navigation and other chords alone', () => {
    expect(keyboardEditFor(base)).toBeNull();
    expect(keyboardEditFor({ ...base, shiftKey: true })).toBeNull();
    expect(keyboardEditFor({ ...base, altKey: true, metaKey: true })).toBeNull();
    expect(keyboardEditFor({ ...base, altKey: true, ctrlKey: true, shiftKey: true })).toBeNull();
  });
});

describe('snapStop', () => {
  it('steps the full distance when no snap point is passed', () => {
    expect(snapStop(100, 133, [500])).toEqual({ time: 133, snapped: false });
  });
  it('stops on a snap point passed on the way, in either direction', () => {
    expect(snapStop(100, 133, [120])).toEqual({ time: 120, snapped: true });
    expect(snapStop(133, 100, [120])).toEqual({ time: 120, snapped: true });
  });
  it('lands on a snap point at the target and takes the nearest of several', () => {
    expect(snapStop(100, 133, [133])).toEqual({ time: 133, snapped: true });
    expect(snapStop(100, 133, [130, 110])).toEqual({ time: 110, snapped: true });
  });
  it('does not re-capture the point it starts on', () => {
    expect(snapStop(120, 153, [120])).toEqual({ time: 153, snapped: false });
  });
});

describe('keyboard cue move', () => {
  beforeEach(() => { useTimelineAnnouncement.setState({ message: '', count: 0 }); });

  it('moves the selected cue one frame and announces the new time', () => {
    load([cue('a', 1000, 2000), cue('b', 5000)], ['a']);
    runKeyboardEdit('move', 1);
    expect(at('a').startMs).toBeCloseTo(1000 + FRAME, 5);
    expect(message()).toBe('Moved cue 1 to 0:01.033');
  });

  it('moves a multi-selection together as one undo step', () => {
    load([cue('a', 1000, 2000), cue('b', 3000, 4000), cue('c', 8000)], ['a', 'b']);
    const before = useChordStore.getState()._undoStack.length;
    runKeyboardEdit('move', 1);
    expect(useChordStore.getState()._undoStack.length).toBe(before + 1);
    expect(at('b').startMs - at('a').startMs).toBeCloseTo(2000, 5);
    expect(at('a').startMs).toBeGreaterThan(1000);
    expect(message()).toMatch(/^Moved 2 cues to /);
    useChordStore.getState().undo();
    expect(at('a').startMs).toBe(1000);
  });

  it('stops on a cue boundary it would otherwise pass (off-grid imported times), then continues', () => {
    load([cue('a', 1000, 2000), cue('b', 2010)], ['a']); // b starts 10ms after a's end
    runKeyboardEdit('move', 1); // the end edge would reach 2033; it stops on b's start at 2010
    expect(at('a').startMs).toBeCloseTo(1010, 5);
    expect(message()).toContain('snapped');
    runKeyboardEdit('move', 1); // the next press continues past it
    expect(at('a').startMs).toBeCloseTo(1010 + FRAME, 5);
    expect(message()).not.toContain('snapped');
  });

  it('snaps to the playhead', () => {
    load([cue('a', 1000, 1500), cue('b', 9000)], ['a'], 1020);
    runKeyboardEdit('move', 1);
    expect(at('a').startMs).toBe(1020);
    expect(message()).toContain('snapped');
  });

  it('refuses to move before zero and says so', () => {
    load([cue('a', 0, 500), cue('b', 4000)], ['a'], 90_000);
    runKeyboardEdit('move', -1);
    expect(at('a').startMs).toBe(0);
    expect(message()).toBe('Cannot move earlier');
  });

  it('says when nothing is selected', () => {
    load([cue('a', 1000)], []);
    runKeyboardEdit('move', 1);
    expect(at('a').startMs).toBe(1000);
    expect(message()).toBe('No cue selected');
  });

  it('announces a repeated identical message again', () => {
    load([cue('a', 0, 500)], ['a'], 90_000);
    runKeyboardEdit('move', -1);
    const first = useTimelineAnnouncement.getState().count;
    runKeyboardEdit('move', -1);
    expect(useTimelineAnnouncement.getState().count).toBe(first + 1);
  });
});

describe('keyboard cue trim', () => {
  it('trims the end by one frame and announces it', () => {
    load([cue('a', 1000, 2000), cue('b', 5000)], ['a']);
    runKeyboardEdit('trim-end', 1);
    expect(at('a').endMs).toBeCloseTo(2033.33, 1);
    expect(message()).toMatch(/^Trimmed end of cue 1 to 0:02.033/);
    runKeyboardEdit('trim-end', -1);
    runKeyboardEdit('trim-end', -1);
    expect(at('a').endMs).toBeLessThan(2000);
  });

  it('trims the start and clamps it before the cue end', () => {
    load([cue('a', 1000, 1050), cue('b', 5000)], ['a'], 90_000);
    runKeyboardEdit('trim-start', 1);
    expect(at('a').startMs).toBeGreaterThan(1000);
    for (let i = 0; i < 6; i++) runKeyboardEdit('trim-start', 1);
    expect(at('a').startMs).toBeLessThan(at('a').endMs!);
  });

  it('cannot trim the end into the next cue', () => {
    load([cue('a', 1000, 1990), cue('b', 2000)], ['a'], 90_000);
    for (let i = 0; i < 4; i++) runKeyboardEdit('trim-end', 1);
    expect(at('a').endMs).toBeLessThanOrEqual(2000);
  });

  it('does nothing, and leaves no empty undo step, when a neighbour already limits the edge', () => {
    load([cue('a', 1000), cue('b', 2000)], ['a'], 90_000); // a's end is b's start, 2000
    const before = useChordStore.getState()._undoStack.length;
    runKeyboardEdit('trim-end', 1);
    expect(useChordStore.getState()._undoStack.length).toBe(before);
    expect(at('a').endMs).toBeNull();
    expect(message()).toBe("Can't extend past next cue");
  });

  it('is a single undo step per press', () => {
    load([cue('a', 1000, 2000), cue('b', 5000)], ['a']);
    const before = useChordStore.getState()._undoStack.length;
    runKeyboardEdit('trim-end', 1);
    expect(useChordStore.getState()._undoStack.length).toBe(before + 1);
  });

  it('announces when nothing is selected', () => {
    load([cue('a', 1000)], []);
    runKeyboardEdit('trim-start', 1);
    expect(message()).toBe('No cue selected');
  });
});
