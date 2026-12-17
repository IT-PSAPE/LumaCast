// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createDefaultProject } from '@lumacast/stream-model';
import { sceneEditorState, SceneHistory } from '../../../../packages/stream-studio/src/features/workspace/scene-history';

describe('LumaStream scene editing history', () => {
  it('undoes and redoes scene changes while discarding redo after a new edit', () => {
    const history = new SceneHistory();
    const initial = createDefaultProject();
    const firstEdit = structuredClone(initial);
    firstEdit.scenes[0]!.name = 'Starting Soon';
    const secondEdit = structuredClone(firstEdit);
    secondEdit.scenes[0]!.name = 'Live';

    history.record(sceneEditorState(initial), 0);
    history.record(sceneEditorState(firstEdit), 800);
    expect(history.undo(sceneEditorState(secondEdit))?.scenes[0]?.name).toBe('Starting Soon');
    const newEdit = structuredClone(firstEdit);
    newEdit.scenes[0]!.name = 'Intermission';
    history.record(sceneEditorState(firstEdit), 1600);
    expect(history.canRedo).toBe(false);
    expect(history.redo(sceneEditorState(newEdit))).toBeNull();
  });

  it('coalesces rapid canvas edits and keeps the latest snapshot for redo', () => {
    const history = new SceneHistory();
    const first = createDefaultProject();
    const second = structuredClone(first);
    second.scenes[0]!.sources.push({
      id: 'color', name: 'Color', kind: 'color', visible: true, muted: false, volume: 1,
      transform: { x: 0, y: 0, width: 1920, height: 1080 }, color: '#000000',
    });
    const third = structuredClone(second);
    third.scenes[0]!.sources[0]!.name = 'Backdrop';

    history.record(sceneEditorState(first), 1000);
    history.record(sceneEditorState(second), 1200);
    const undone = history.undo(sceneEditorState(third));
    expect(undone?.scenes[0]?.sources).toHaveLength(0);
    expect(history.redo(sceneEditorState(undone!))?.scenes[0]?.sources[0]?.name).toBe('Backdrop');
  });

  it('caps stored snapshots and clears both directions', () => {
    const history = new SceneHistory(2);
    let previous = createDefaultProject();
    for (let index = 0; index < 3; index++) {
      const next = structuredClone(previous);
      next.scenes[0]!.name = `Scene ${index}`;
      history.record(sceneEditorState(previous), index * 1000);
      previous = next;
    }
    expect(history.undo(sceneEditorState(previous))?.scenes[0]?.name).toBe('Scene 1');
    expect(history.undo(sceneEditorState(previous))?.scenes[0]?.name).toBe('Scene 0');
    expect(history.canUndo).toBe(false);
    history.clear();
    expect(history.canRedo).toBe(false);
  });

  it('restores scene-switch bindings when undoing a scene change', () => {
    const history = new SceneHistory();
    const before = createDefaultProject();
    const sceneId = before.scenes[0]!.id;
    before.sceneSwitchHotkeys[sceneId] = 'Control+Shift+1';
    before.sourceVisibilityHotkeys.source = 'Control+Shift+2';
    const after = structuredClone(before);
    after.sceneSwitchHotkeys = {};
    after.sourceVisibilityHotkeys = {};
    history.record(sceneEditorState(before), 0);

    const undone = history.undo(sceneEditorState(after));
    expect(undone?.sceneSwitchHotkeys).toEqual({ [sceneId]: 'Control+Shift+1' });
    expect(undone?.sourceVisibilityHotkeys).toEqual({ source: 'Control+Shift+2' });
  });

  it('restores playlists and the active playlist together with the scenes', () => {
    const history = new SceneHistory();
    const before = createDefaultProject();
    const sceneId = before.scenes[0]!.id;
    const after = { ...structuredClone(before), playlists: [{ id: 'p1', name: 'Show', sceneIds: [sceneId] }], activePlaylistId: 'p1' };
    history.record(sceneEditorState(before), 0);
    const restored = history.undo(sceneEditorState(after));
    expect(restored?.playlists).toBeUndefined();
    expect(restored?.activePlaylistId).toBeUndefined();
    expect(history.redo(sceneEditorState(before))).toMatchObject({ playlists: [{ id: 'p1', name: 'Show', sceneIds: [sceneId] }], activePlaylistId: 'p1' });
  });
});
