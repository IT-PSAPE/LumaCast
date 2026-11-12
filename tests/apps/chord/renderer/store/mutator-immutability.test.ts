import { describe, expect, it } from 'vitest';
import { createChordStore } from '../../../../../apps/chord/renderer/store/create-store';
import { createMockApi } from '../../../../../apps/chord/renderer/mock-api';
import { createEmptyProject } from '../../../../../apps/chord/shared/project-schema';
import type { ChordCue, ChordProject } from '../../../../../apps/chord/shared/project';

// `updateProject` hands mutators a shallow copy of the project, so a mutator
// that edits a nested value in place would silently rewrite every revision in
// the undo history. Freezing each revision deeply turns any such write into a
// TypeError (ES modules run in strict mode), and the snapshot comparison proves
// undo still restores the exact previous state.
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function loadedStore() {
  const store = createChordStore(createMockApi());
  const cues: ChordCue[] = Array.from({ length: 6 }, (_, i) => ({
    id: `cue-${i}`,
    startMs: i * 1000,
    endMs: i % 2 === 0 ? i * 1000 + 500 : null,
    text: `Line ${i}`,
    override: i === 1 ? { text: { color: '#ff0000' } } : null,
  }));
  const project: ChordProject = { ...createEmptyProject('2026-01-01T00:00:00.000Z', 'p'), cues };
  store.getState().loadDocument({ project, path: null });
  return store;
}

const media = { path: '/media/clip.mp4', name: 'clip.mp4', durationMs: 4000 };

describe('store mutators never edit a previous revision in place', () => {
  const mutators: Array<[string, (s: ReturnType<typeof loadedStore>['getState']) => void]> = [
    ['addCue', (s) => { s().addCue(1500, 'Inserted'); }],
    ['updateCue', (s) => s().updateCue('cue-2', { text: 'Edited', startMs: 2100 })],
    ['setCueText', (s) => s().setCueText('cue-3', 'Typing', undefined)],
    ['moveCues', (s) => s().moveCues(['cue-1', 'cue-2'], 250)],
    ['trimCue (end)', (s) => s().trimCue('cue-0', 'end', 700)],
    ['trimCue (start)', (s) => s().trimCue('cue-2', 'start', 2100)],
    ['splitCueAt', (s) => s().splitCueAt('cue-0', 250)],
    ['deleteCues', (s) => s().deleteCues(['cue-4', 'cue-5'])],
    ['duplicateCue', (s) => { s().duplicateCue('cue-1', 1000); }],
    ['detachCue', (s) => s().detachCue('cue-3')],
    ['relinkCue', (s) => s().relinkCue('cue-1')],
    ['setCueOverride', (s) => s().setCueOverride('cue-1', deepFreeze({ text: { color: '#00ff00' } }))],
    ['setCueOverride (clear)', (s) => s().setCueOverride('cue-1', null)],
    ['replaceCues', (s) => s().replaceCues(deepFreeze([{ id: 'n1', startMs: 5, endMs: null, text: 'New', override: null }]))],
    ['setTheme', (s) => s().setTheme({ text: { ...s().document.project.theme.text, color: '#123456' } })],
    ['applyPreset', (s) => s().applyPreset('default')],
    ['setBackground (media)', (s) => s().setBackground(
      deepFreeze({ kind: 'video' as const, media: { ...media }, fit: 'cover' as const, dim: 0.2, blur: 0, loop: true }),
      'file:///media/clip.mp4',
    )],
    ['setBackground (color)', (s) => s().setBackground(deepFreeze({ kind: 'color' as const, color: '#222222' }), null)],
    ['setComposition (size)', (s) => s().setComposition({ width: 1280, height: 720 })],
    ['setComposition (fps)', (s) => s().setComposition({ fps: 60 })],
    ['setAudio', (s) => s().setAudio(deepFreeze({ ...media }), 'file:///media/clip.mp4')],
    ['setAudio (remove)', (s) => s().setAudio(null, null)],
    ['setTitle', (s) => s().setTitle('Renamed')],
    ['tapMark (time existing cue)', (s) => { s().setTool('tap'); s().seek(1234); s().tapMark(); }],
    ['tapMark (append cue)', (s) => {
      s().setTool('tap');
      for (let i = 0; i < 8; i++) { s().seek(9000 + i * 100); s().tapMark(); }
    }],
  ];

  it.each(mutators)('%s leaves a frozen previous revision intact and undoable', (_name, run) => {
    const store = loadedStore();
    const get = store.getState;
    const before = deepFreeze(get().document.project);
    const snapshot = JSON.stringify(before);

    expect(() => run(get)).not.toThrow();
    deepFreeze(get().document.project);

    expect(JSON.stringify(before)).toBe(snapshot);
    // Some entries (tap marking) record several steps; unwind them all.
    while (get().canUndo) get().undo();
    expect(get().document.project).toBe(before);
  });

  it('survives every mutator in sequence with every revision frozen, then unwinds exactly', () => {
    const store = loadedStore();
    const get = store.getState;
    const original = deepFreeze(get().document.project);
    const snapshot = JSON.stringify(original);

    for (const [, run] of mutators) {
      expect(() => run(get)).not.toThrow();
      deepFreeze(get().document.project);
    }
    while (get().canUndo) get().undo();

    expect(get().document.project).toBe(original);
    expect(JSON.stringify(original)).toBe(snapshot);
    while (get().canRedo) get().redo();
    expect(get().document.project).not.toBe(original);
  });

  it('a transaction over several edits leaves its base revision frozen-safe', () => {
    const store = loadedStore();
    const get = store.getState;
    const base = deepFreeze(get().document.project);
    get().beginTransaction('Drag');
    get().moveCues(['cue-1'], 100);
    deepFreeze(get().document.project);
    get().moveCues(['cue-1'], 100);
    deepFreeze(get().document.project);
    get().endTransaction();
    get().undo();
    expect(get().document.project).toBe(base);
  });
});
