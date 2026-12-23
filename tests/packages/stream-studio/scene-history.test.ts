import { describe, expect, it } from 'vitest';
import { createDefaultProject, type StreamProject } from '@lumacast/stream-model';
import { applySceneEditorState, describeSceneEdit, sceneEditorState, sceneHistoryBlockReason, sceneHistoryChange, SceneHistory } from '../../../packages/stream-studio/src/shared/scene-history';

function project(): StreamProject {
  const base = createDefaultProject();
  return { ...base, studioMode: true, scenes: [...base.scenes, { id: 'other', name: 'Other', sources: [] }] };
}

describe('Stream scene history', () => {
  it('keeps Program routing and hotkeys while restoring edits', () => {
    const before = project();
    const current = { ...before, activeSceneId: 'other', sceneSwitchHotkeys: { other: 'Control+F1' },
      scenes: before.scenes.map((scene) => scene.id === 'other' ? { ...scene, name: 'Renamed' } : scene) };
    const restored = applySceneEditorState(current, sceneEditorState(before));
    expect(restored.liveSceneId).toBe(current.liveSceneId);
    expect(restored.activeSceneId).toBe('other');
    expect(restored.sceneSwitchHotkeys).toEqual(current.sceneSwitchHotkeys);
    expect(restored.scenes[1]?.name).toBe('Other');
    expect(describeSceneEdit(sceneEditorState(before), sceneEditorState(current))).toBe('rename scene');
  });

  it('blocks edits to the live graph in single view and removal of bound scenes', () => {
    const before = { ...project(), studioMode: false };
    const next = { ...before, scenes: before.scenes.map((scene) => scene.id === before.liveSceneId ? { ...scene, name: 'Changed' } : scene) };
    expect(sceneHistoryBlockReason(before, next, null)).toMatch(/Program/);
    const bound = { ...project(), sceneSwitchHotkeys: { other: 'Control+F1' } };
    expect(sceneHistoryBlockReason(bound, { ...bound, scenes: bound.scenes.filter((scene) => scene.id !== 'other') }, null)).toMatch(/hotkey/);
  });

  it('groups one gesture and clears redo on a new edit', () => {
    const state = sceneEditorState(project());
    const history = new SceneHistory(2);
    history.record(state, 'move source', 'drag-1');
    history.record(state, 'move source', 'drag-1');
    expect(history.undoLabel).toBe('move source');
    expect(history.undo(state)).toEqual(state);
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(true);
    history.record(state, 'rename playlist');
    expect(history.canRedo).toBe(false);
    expect(history.undoLabel).toBe('rename playlist');
  });

  it('drops the step of a gesture that was put back, and only that step', () => {
    const state = sceneEditorState(project());
    const history = new SceneHistory();
    history.record(state, 'rename scene');
    history.record(state, 'move source', 'drag-1');
    history.record(state, 'move source', 'drag-1', true);
    expect(history.undoLabel).toBe('rename scene');
    history.record(state, 'move source', 'drag-1');
    history.record(state, 'crop source', 'drag-1');
    expect(history.undoLabel).toBe('crop source');
    history.record(state, 'add source');
    history.record(state, 'move source', 'drag-1', true);
    history.undo(state);
    expect(history.undoLabel).toBe('add source');
  });

  it('ignores selection and routing changes in history', () => {
    const before = project();
    const selected = { ...before, activeSceneId: 'other', liveSceneId: 'other' };
    expect(sceneHistoryChange(sceneEditorState(before), sceneEditorState(selected))).toBe(false);
  });
});
