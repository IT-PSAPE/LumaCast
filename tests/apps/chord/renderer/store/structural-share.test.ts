import { describe, expect, it } from 'vitest';
import { shareStructure } from '../../../../../apps/chord/renderer/store/structural-share';
import { createChordStore } from '../../../../../apps/chord/renderer/store/create-store';
import { createMockApi } from '../../../../../apps/chord/renderer/mock-api';
import { createEmptyProject } from '../../../../../apps/chord/shared/project-schema';
import type { ChordCue } from '../../../../../apps/chord/shared/project';

describe('shareStructure', () => {
  it('returns the previous reference when nothing changed', () => {
    const previous = { a: 1, nested: { list: [1, 2, { x: 'y' }] } };
    expect(shareStructure(previous, structuredClone(previous))).toBe(previous);
  });

  it('reuses unchanged subtrees and replaces only the changed path', () => {
    const previous = { theme: { color: 'red' }, cues: [{ id: 'a', text: 'one' }, { id: 'b', text: 'two' }] };
    const next = structuredClone(previous);
    next.cues[1]!.text = 'changed';
    const shared = shareStructure(previous, next);

    expect(shared).not.toBe(previous);
    expect(shared.theme).toBe(previous.theme);
    expect(shared.cues[0]).toBe(previous.cues[0]);
    expect(shared.cues[1]).not.toBe(previous.cues[1]);
    expect(shared.cues[1]!.text).toBe('changed');
  });

  it('matches id-bearing items by id, so a re-sort keeps sharing', () => {
    const previous = { cues: [{ id: 'a', text: 'one' }, { id: 'b', text: 'two' }] };
    const next = { cues: [{ id: 'b', text: 'two' }, { id: 'a', text: 'one' }] };
    const shared = shareStructure(previous, next);
    expect(shared.cues[0]).toBe(previous.cues[1]);
    expect(shared.cues[1]).toBe(previous.cues[0]);
  });

  it('treats added and removed keys and items as changes', () => {
    const previous = { a: 1, list: [{ id: 'a' }] };
    expect(shareStructure(previous, { a: 1, b: 2, list: [{ id: 'a' }] })).toEqual({ a: 1, b: 2, list: [{ id: 'a' }] });
    expect(shareStructure(previous, { a: 1, list: [] })).toEqual({ a: 1, list: [] });
    expect(shareStructure(previous, { a: 1, list: [{ id: 'a' }, { id: 'b' }] }).list[0]).toBe(previous.list[0]);
  });

  it('does not conflate an explicit undefined with a missing key', () => {
    const previous: { a: number; b?: number } = { a: 1 };
    const next: { a: number; b?: number } = { a: 1, b: undefined };
    expect(shareStructure(previous, next)).not.toBe(previous);
  });
});

function distinctObjects(root: unknown, seen = new Set<object>()): Set<object> {
  if (typeof root !== 'object' || root === null || seen.has(root)) return seen;
  seen.add(root);
  for (const value of Object.values(root)) distinctObjects(value, seen);
  return seen;
}

describe('undo history memory', () => {
  const CUES = 400;
  const EDITS = 200;

  function loadedStore() {
    const store = createChordStore(createMockApi());
    const cues: ChordCue[] = Array.from({ length: CUES }, (_, i) => ({
      id: `cue-${i}`, startMs: i * 1000, endMs: null, text: `Line ${i}`, override: null,
    }));
    store.getState().loadDocument({ project: { ...createEmptyProject('2026-01-01T00:00:00.000Z', 'p'), cues }, path: null });
    return store;
  }

  it('shares unchanged cues between history entries instead of copying the project per step', () => {
    const store = loadedStore();
    for (let i = 0; i < EDITS; i++) store.getState().updateCue(`cue-${i % 3}`, { text: `edit ${i}` });

    const stack = store.getState()._undoStack;
    expect(stack).toHaveLength(EDITS);

    // 200 whole-project clones would be 200 x 400 cues; sharing keeps it near
    // the 400 originals plus one new object per edit.
    const all = new Set<object>();
    for (const entry of stack) distinctObjects(entry.project, all);
    distinctObjects(store.getState().document.project, all);
    const cueObjects = [...all].filter((value) => 'startMs' in value);
    expect(cueObjects.length).toBeLessThan(CUES + EDITS * 2);
    expect(cueObjects.length).toBeLessThan((CUES * EDITS) / 20);
  });

  it('keeps history bounded at the undo limit and still undoes correctly through the shared snapshots', () => {
    const store = loadedStore();
    for (let i = 0; i < EDITS + 30; i++) store.getState().updateCue('cue-0', { text: `edit ${i}` });
    expect(store.getState()._undoStack).toHaveLength(EDITS);

    store.getState().undo();
    expect(store.getState().document.project.cues[0]?.text).toBe(`edit ${EDITS + 28}`);
    expect(store.getState().document.project.cues[1]?.text).toBe('Line 1');
    store.getState().redo();
    expect(store.getState().document.project.cues[0]?.text).toBe(`edit ${EDITS + 29}`);
  });

  it('records a move as one step that undoes to the exact earlier times', () => {
    const store = loadedStore();
    const before = store.getState().document.project.cues.map((cue) => cue.startMs);
    store.getState().moveCues(['cue-5'], 250);
    expect(store.getState().document.project.cues.find((cue) => cue.id === 'cue-5')?.startMs).toBe(5250);
    store.getState().undo();
    expect(store.getState().document.project.cues.map((cue) => cue.startMs)).toEqual(before);
  });
});
