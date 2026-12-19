// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getWorkspaceMenu, runWorkspaceMenuCommand } from '@lumacast/commands';
import { useEditorSaveShortcut } from '../../../apps/cast/renderer/screens/shared/use-editor-save-shortcut';
const gateway = vi.hoisted(() => ({ platform: 'darwin' }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: gateway }));

const elementHistory = vi.hoisted(() => ({
  canUndo: false, canRedo: false, undo: vi.fn(async () => undefined), redo: vi.fn(async () => undefined),
  undoLabel: 'Undo edit object', redoLabel: 'Redo edit object',
}));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({ useElements: () => elementHistory }));
const draftHistory = {
  canUndo: false, canRedo: false, undoDraft: vi.fn(), redoDraft: vi.fn(),
};

afterEach(() => {
  cleanup();
  elementHistory.canUndo = false;
  elementHistory.canRedo = false;
  elementHistory.undo.mockClear();
  elementHistory.redo.mockClear();
});

it('gives the focused canvas its own history without draft fallback', async () => {
  const save = vi.fn(async () => undefined);
  const undoDraft = vi.fn();
  const history = { canUndo: true, canRedo: false, undoDraft, redoDraft: vi.fn() };
  const canvas = document.createElement('section');
  canvas.dataset.shortcutPanel = 'canvas';
  canvas.tabIndex = -1;
  document.body.append(canvas);
  const view = renderHook(() => useEditorSaveShortcut('item-editor', save, true, false, history));
  expect(await runWorkspaceMenuCommand('item-editor', 'edit.undo')).toBe(true);
  expect(undoDraft).toHaveBeenCalledOnce();
  act(() => canvas.focus());
  expect(getWorkspaceMenu('item-editor')?.commands).toEqual(['file.save']);
  expect(await runWorkspaceMenuCommand('item-editor', 'edit.undo')).toBe(false);
  elementHistory.canUndo = true;
  view.rerender();
  expect(getWorkspaceMenu('item-editor')?.undoLabel).toBe('Undo edit object');
  expect(await runWorkspaceMenuCommand('item-editor', 'edit.undo')).toBe(true);
  expect(elementHistory.undo).toHaveBeenCalledOnce();
  expect(undoDraft).toHaveBeenCalledOnce();
  view.unmount();
  canvas.remove();
});

it('saves an editor draft on exact Mod+S and exposes it to the native menu', async () => {
  const save = vi.fn(async () => undefined);
  const view = renderHook(({ pending, pushing }) => useEditorSaveShortcut('stage-editor', save, pending, pushing, draftHistory), {
    initialProps: { pending: true, pushing: false },
  });
  expect(getWorkspaceMenu('stage-editor')?.commands).toEqual(['file.save']);
  fireEvent.keyDown(window, { key: 's', metaKey: true, ctrlKey: true });
  fireEvent.keyDown(window, { key: 's', ctrlKey: true });
  fireEvent.keyDown(window, { key: 's', metaKey: true, shiftKey: true });
  fireEvent.keyDown(window, { key: 's', metaKey: true, repeat: true });
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 's', metaKey: true });
  expect(save).toHaveBeenCalledOnce();
  expect(await runWorkspaceMenuCommand('stage-editor', 'file.save')).toBe(true);
  expect(save).toHaveBeenCalledTimes(2);
  view.rerender({ pending: false, pushing: false });
  expect(getWorkspaceMenu('stage-editor')?.commands).toEqual([]);
  view.unmount();
});

it('uses Ctrl as Mod outside macOS', () => {
  gateway.platform = 'win32';
  const save = vi.fn(async () => undefined);
  const view = renderHook(() => useEditorSaveShortcut('stage-editor', save, true, false, draftHistory));
  fireEvent.keyDown(window, { key: 's', metaKey: true });
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 's', ctrlKey: true });
  expect(save).toHaveBeenCalledOnce();
  view.unmount();
  gateway.platform = 'darwin';
});

it('commits a focused name or notes field before saving the editor', async () => {
  let committed = false;
  const save = vi.fn(async () => { expect(committed).toBe(true); });
  const view = renderHook(() => useEditorSaveShortcut('item-editor', save, true, false, draftHistory));
  const inspector = document.createElement('div');
  inspector.dataset.uiRegion = 'inspector-panel';
  const name = document.createElement('input');
  name.setAttribute('aria-label', 'Name');
  name.addEventListener('blur', () => { committed = true; });
  inspector.append(name);
  document.body.append(inspector);
  name.focus();
  fireEvent.keyDown(name, { key: 's', metaKey: true });
  await waitFor(() => expect(save).toHaveBeenCalledOnce());

  committed = false;
  const notes = document.createElement('textarea');
  notes.setAttribute('aria-label', 'Slide notes');
  notes.addEventListener('blur', () => { committed = true; });
  document.body.append(notes);
  notes.focus();
  fireEvent.keyDown(notes, { key: 's', metaKey: true });
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  view.unmount();
  inspector.remove();
  notes.remove();
});

it('offers native Save for a focused name field before its blur creates a pending draft', async () => {
  let committed = false;
  const save = vi.fn(async () => { expect(committed).toBe(true); });
  const view = renderHook(() => useEditorSaveShortcut('theme-editor', save, false, false, draftHistory));
  const inspector = document.createElement('div');
  inspector.dataset.uiRegion = 'inspector-panel';
  const name = document.createElement('input');
  name.setAttribute('aria-label', 'Name');
  name.addEventListener('blur', () => { committed = true; });
  const other = document.createElement('input');
  inspector.append(name, other);
  document.body.append(inspector);
  act(() => other.focus());
  expect(getWorkspaceMenu('theme-editor')?.commands).not.toContain('file.save');
  act(() => name.focus());
  expect(getWorkspaceMenu('theme-editor')?.commands).toContain('file.save');
  await act(async () => { expect(await runWorkspaceMenuCommand('theme-editor', 'file.save')).toBe(true); });
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  view.unmount();
  inspector.remove();
});

it('leaves text editors and dialogs in control and suppresses saves while pushing', () => {
  const save = vi.fn(async () => undefined);
  const view = renderHook(() => useEditorSaveShortcut('overlay-editor', save, true, true, draftHistory));
  const input = document.createElement('input');
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  document.body.append(input, dialog);
  fireEvent.keyDown(input, { key: 's', metaKey: true });
  fireEvent.keyDown(dialog, { key: 's', metaKey: true });
  fireEvent.keyDown(window, { key: 's', metaKey: true });
  expect(save).not.toHaveBeenCalled();
  expect(getWorkspaceMenu('overlay-editor')?.commands).toEqual([]);
  view.unmount();
  input.remove();
  dialog.remove();
});
