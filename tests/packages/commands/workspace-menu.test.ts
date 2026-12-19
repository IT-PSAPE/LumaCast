import { expect, it, vi } from 'vitest';
import { getWorkspaceMenu, runWorkspaceMenuCommand, setWorkspaceMenu, subscribeWorkspaceMenus } from '@lumacast/commands';

it('keeps the current workspace actions separate and ignores stale cleanup', async () => {
  const notify = vi.fn();
  const unsubscribe = subscribeWorkspaceMenus(notify);
  const first = vi.fn();
  const latest = vi.fn(async () => undefined);
  const stopFirst = setWorkspaceMenu('stream', { ownsHistory: true, undoLabel: 'Undo scene', actions: { 'edit.undo': first } });
  const snapshot = getWorkspaceMenu('stream');
  const stopLatest = setWorkspaceMenu('stream', { ownsHistory: true, undoLabel: 'Undo scene', actions: { 'edit.undo': latest } });
  expect(getWorkspaceMenu('stream')).toBe(snapshot);
  expect(getWorkspaceMenu('automation-editor')).toBeNull();
  expect(notify).toHaveBeenCalledOnce();
  stopFirst();
  expect(await runWorkspaceMenuCommand('stream', 'edit.undo')).toBe(true);
  expect(latest).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  expect(await runWorkspaceMenuCommand('stream', 'edit.redo')).toBe(false);
  stopLatest();
  expect(getWorkspaceMenu('stream')).toBeNull();
  expect(notify).toHaveBeenCalledTimes(2);
  unsubscribe();
});
