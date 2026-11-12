import { describe, expect, it, vi } from 'vitest';
import { createChordStore } from '../../../../../apps/chord/renderer/store/create-store';
import { createMockApi } from '../../../../../apps/chord/renderer/mock-api';
import { createEmptyProject } from '../../../../../apps/chord/shared/project-schema';
import type { ChordCue } from '../../../../../apps/chord/shared/project';

function loadedStore() {
  const store = createChordStore(createMockApi());
  const cues: ChordCue[] = Array.from({ length: 50 }, (_, i) => ({
    id: `cue-${i}`, startMs: i * 1000, endMs: null, text: `Line ${i}`, override: null,
  }));
  store.getState().loadDocument({ project: { ...createEmptyProject('2026-01-01T00:00:00.000Z', 'p'), cues }, path: null });
  return store;
}

describe('updateProject copy cost', () => {
  it('never deep-clones the project, whatever the edit', () => {
    const spy = vi.spyOn(globalThis, 'structuredClone');
    const store = loadedStore();
    spy.mockClear();
    store.getState().setCueText('cue-3', 'typing');
    store.getState().setTitle('Renamed');
    store.getState().applyPreset('default');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('a text edit keeps the identity of every untouched subtree and cue', () => {
    const store = loadedStore();
    const before = store.getState().document.project;
    store.getState().setCueText('cue-3', 'typing');
    const after = store.getState().document.project;

    expect(after).not.toBe(before);
    expect(after.cues[3]!.text).toBe('typing');
    expect(after.theme).toBe(before.theme);
    expect(after.composition).toBe(before.composition);
    expect(after.background).toBe(before.background);
    after.cues.forEach((cue, index) => {
      if (index !== 3) expect(cue).toBe(before.cues[index]);
    });
  });

  it('leaves the previous revision untouched so undo restores it exactly', () => {
    const store = loadedStore();
    const before = store.getState().document.project;
    const snapshot = JSON.stringify(before);
    store.getState().setCueText('cue-3', 'typing');
    store.getState().setTitle('Renamed');
    expect(JSON.stringify(before)).toBe(snapshot);
    store.getState().undo();
    store.getState().undo();
    expect(JSON.stringify(store.getState().document.project)).toBe(snapshot);
  });
});
