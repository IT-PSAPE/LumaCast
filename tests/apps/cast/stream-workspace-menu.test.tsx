// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getWorkspaceMenu, runWorkspaceMenuCommand } from '@lumacast/commands';
import { useStreamWorkspaceMenu } from '../../../apps/cast/renderer/screens/stream/use-stream-workspace-menu';

const workbench = vi.hoisted(() => vi.fn());
vi.mock('@lumacast/stream-studio', async () => ({
  useWorkbenchContext: workbench,
  streamSourceTarget: (await import('../../../packages/stream-studio/src/features/hotkeys/use-window-shortcuts')).streamSourceTarget,
}));

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function setup() {
  const source = { id: 'a', visible: true, locked: false, kind: 'text' };
  const sources = {
    selectedSource: source, selectedSourceIds: ['a'], collapsedGroupIds: [], selectCanvasSources: vi.fn(),
    copySelectedSource: vi.fn(), canCutSelectedSource: true, cutSelectedSource: vi.fn(), duplicateSelectedSource: vi.fn(),
    removeSelectedSource: vi.fn(), clearSourceSelection: vi.fn(), sourceClipboardAvailable: true, pasteSource: vi.fn(),
  };
  const workspace = { undoAvailable: true, undoSceneEdit: vi.fn(), undoLabel: 'move source', redoAvailable: false };
  const scenes = { duplicateActiveScene: vi.fn(), transition: false };
  const playlists = { duplicatePlaylist: vi.fn() };
  const creation = { createScene: vi.fn(), createPlaylist: vi.fn() };
  const project = { activeSceneId: 'one', scenes: [{ id: 'one', sources: [source] }] };
  workbench.mockReturnValue({ features: { sources, scenes, playlists, workspace }, runtime: { project }, working: false });
  const canvas = document.createElement('div');
  canvas.tabIndex = 0;
  canvas.dataset.shortcutPanel = 'stream-canvas';
  document.body.append(canvas);
  const hook = renderHook(() => useStreamWorkspaceMenu(creation));
  return { ...hook, workspace, scenes, sources, playlists, creation, canvas };
}

it('publishes the active Stream history and creation actions only while mounted', async () => {
  const { workspace, creation, unmount } = setup();
  expect(getWorkspaceMenu('stream')).toEqual({
    commands: ['edit.undo', 'file.newPlaylist', 'file.newScene'], ownsHistory: true, undoLabel: 'move source', redoLabel: null,
  });
  expect(await runWorkspaceMenuCommand('stream', 'edit.undo')).toBe(true);
  expect(workspace.undoSceneEdit).toHaveBeenCalledOnce();
  expect(await runWorkspaceMenuCommand('stream', 'file.newScene')).toBe(true);
  expect(creation.createScene).toHaveBeenCalledOnce();
  expect(await runWorkspaceMenuCommand('stream', 'file.newPlaylist')).toBe(true);
  expect(creation.createPlaylist).toHaveBeenCalledOnce();
  unmount();
  expect(getWorkspaceMenu('stream')).toBeNull();
});

it('limits source commands to the focused surface and rechecks eligibility after opening the menu', async () => {
  const { canvas, sources } = setup();
  canvas.focus();
  expect(getWorkspaceMenu('stream')?.commands).toEqual(expect.arrayContaining([
    'edit.copy', 'edit.paste', 'edit.cut', 'edit.delete', 'edit.duplicate', 'edit.selectAll', 'edit.clearSelection',
  ]));
  await runWorkspaceMenuCommand('stream', 'edit.selectAll');
  expect(sources.selectCanvasSources).toHaveBeenCalledOnce();
  await runWorkspaceMenuCommand('stream', 'edit.copy');
  expect(sources.copySelectedSource).toHaveBeenCalledOnce();
  sources.canCutSelectedSource = false;
  await runWorkspaceMenuCommand('stream', 'edit.cut');
  expect(sources.cutSelectedSource).not.toHaveBeenCalled();
  const modal = document.createElement('div');
  modal.setAttribute('role', 'dialog');
  document.body.append(modal);
  await runWorkspaceMenuCommand('stream', 'edit.delete');
  expect(sources.removeSelectedSource).not.toHaveBeenCalled();
  modal.remove();
  const input = document.createElement('input');
  canvas.append(input);
  input.focus();
  expect(getWorkspaceMenu('stream')?.commands).toEqual([]);
  expect(await runWorkspaceMenuCommand('stream', 'edit.paste')).toBe(false);
});

it('duplicates only the focused scene or playlist and blocks duplicate during transitions', async () => {
  const { scenes, playlists, sources } = setup();
  const row = document.createElement('div');
  row.dataset.streamRow = 'scene';
  row.dataset.streamRowId = 'one';
  row.tabIndex = 0;
  document.body.append(row);
  row.focus();
  await runWorkspaceMenuCommand('stream', 'edit.duplicate');
  expect(scenes.duplicateActiveScene).toHaveBeenCalledExactlyOnceWith('one');
  row.dataset.streamRow = 'playlist';
  row.dataset.streamRowId = 'two';
  await runWorkspaceMenuCommand('stream', 'edit.duplicate');
  scenes.transition = true;
  await runWorkspaceMenuCommand('stream', 'edit.duplicate');
  expect(playlists.duplicatePlaylist).toHaveBeenCalledExactlyOnceWith('two');
  expect(sources.duplicateSelectedSource).not.toHaveBeenCalled();
});
