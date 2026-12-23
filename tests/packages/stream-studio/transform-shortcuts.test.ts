// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StreamPlatform } from '@lumacast/stream-model';
import { useHotkeys, type UseHotkeysParams } from '../../../packages/stream-studio/src/features/hotkeys/use-hotkeys';
import { serializeAppMenus } from '../../../packages/stream-studio/src/shared/app-menu';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

it('shows canvas keys without registering shifted letters as native macOS accelerators', () => {
  const [menu] = serializeAppMenus([{ id: 'edit', label: 'Edit', entries: [
    { id: 'edit.transform.stretch', label: 'Stretch', shortcut: '⇧S' },
    { id: 'edit.delete', label: 'Delete', shortcut: 'Delete' },
  ] }], 'darwin');
  expect(menu?.submenu?.[0]?.label).toContain('⇧S');
  expect(menu?.submenu?.map((item) => item.accelerator)).toEqual([undefined, undefined]);
});

function setup(platform: StreamPlatform = 'darwin', canvasEdit: unknown = null) {
  const selectedSource = { id: 'source', kind: 'image', visible: true, locked: false };
  const sources = {
    selectedSource, selectedSourceIds: ['source'], collapsedGroupIds: [], stretchSource: vi.fn(), centerSource: vi.fn(),
    fitSource: vi.fn(), resetSourceTransform: vi.fn(), selectCanvasSources: vi.fn(), clearSourceSelection: vi.fn(),
    removeSelectedSource: vi.fn(), nudgeSelectedSources: vi.fn(), resizeSelectedSources: vi.fn(),
    duplicateSelectedSource: vi.fn(), copySelectedSource: vi.fn(), pasteSource: vi.fn(), cutSelectedSource: vi.fn(),
    sourceClipboardAvailable: true, groupSelectedSources: vi.fn(), ungroupSelectedSource: vi.fn(),
    setSourceMenuOpen: vi.fn(), canGroupSelectedSources: true,
    canvasEdit, stepCanvasSelection: vi.fn(), editSelectedSource: vi.fn(), endCanvasEdit: vi.fn(),
  };
  const params = {
    sources, undoSceneEdit: vi.fn(), redoSceneEdit: vi.fn(), startRecording: vi.fn(),
    windowShortcutsEnabled: { current: true },
    project: { activeSceneId: 'active', scenes: [{ id: 'active', sources: [selectedSource] }] },
    api: { platform, onGlobalHotkey: () => () => {} },
  };
  renderHook(() => useHotkeys(params as unknown as UseHotkeysParams));
  const surface = document.createElement('div');
  surface.dataset.shortcutPanel = 'stream-canvas';
  surface.tabIndex = 0;
  document.body.append(surface);
  surface.focus();
  const press = (key: string, modifiers: KeyboardEventInit = {}) => fireEvent.keyDown(surface, { key, ...modifiers });
  return { ...params, press, surface };
}

it('uses exact Shift transforms and leaves Reload, Save and Force Reload to the host', () => {
  const { press, sources, startRecording } = setup();
  for (const [key, action] of Object.entries({
    F: sources.fitSource, S: sources.stretchSource, C: sources.centerSource, R: sources.resetSourceTransform,
  })) {
    expect(press(key, { shiftKey: true })).toBe(false);
    expect(press(key, { shiftKey: true, repeat: true })).toBe(true);
    expect(press(key, { shiftKey: true, metaKey: true })).toBe(true);
    expect(press(key, { shiftKey: true, ctrlKey: true })).toBe(true);
    expect(press(key, { shiftKey: true, altKey: true })).toBe(true);
    expect(action).toHaveBeenCalledExactlyOnceWith(sources.selectedSource);
  }
  for (const key of ['r', 's', 'f', ',']) expect(press(key, { metaKey: true })).toBe(true);
  expect(startRecording).not.toHaveBeenCalled();
});

it('steps through the canvas and opens the selected source, and first closes what is open', () => {
  const { press, sources } = setup();
  for (const [key, step] of [['PageUp', 'previous'], ['PageDown', 'next'], ['Home', 'first'], ['End', 'last']]) {
    expect(press(key!)).toBe(false);
    expect(sources.stepCanvasSelection).toHaveBeenLastCalledWith(step);
  }
  expect(press('Enter')).toBe(false);
  expect(sources.editSelectedSource).toHaveBeenCalledOnce();
  // With the command key it stays the transition to Program.
  expect(press('Enter', { metaKey: true })).toBe(true);
  cleanup();
  document.body.replaceChildren();
  const cropping = setup('darwin', { kind: 'crop' });
  cropping.press('Enter');
  cropping.press('Escape');
  expect(cropping.sources.endCanvasEdit).toHaveBeenCalledTimes(2);
  expect(cropping.sources.editSelectedSource).not.toHaveBeenCalled();
  expect(cropping.sources.clearSourceSelection).not.toHaveBeenCalled();
});

it.each(['win32', 'darwin', 'linux'] as const)('uses only the platform modifier for %s source and history edits', (platform) => {
  const { press, sources, undoSceneEdit, redoSceneEdit } = setup(platform);
  const primary = platform === 'darwin' ? { metaKey: true } : { ctrlKey: true };
  const other = platform === 'darwin' ? { ctrlKey: true } : { metaKey: true };
  for (const [key, action] of Object.entries({
    c: sources.copySelectedSource, v: sources.pasteSource, x: sources.cutSelectedSource, d: sources.duplicateSelectedSource,
    a: sources.selectCanvasSources, g: sources.groupSelectedSources, z: undoSceneEdit, y: redoSceneEdit,
  })) {
    expect(press(key, primary)).toBe(false);
    expect(press(key, { ...primary, ...other })).toBe(true);
    expect(press(key, other)).toBe(true);
    expect(press(key, { ...primary, altKey: true })).toBe(true);
    expect(press(key, { ...primary, repeat: true })).toBe(true);
    expect(press(key, { ...primary, isComposing: true })).toBe(true);
    expect(action).toHaveBeenCalledOnce();
  }
  expect(press('Z', { ...primary, shiftKey: true })).toBe(false);
  expect(redoSceneEdit).toHaveBeenCalledTimes(2);
  expect(press('V', { ...primary, shiftKey: true })).toBe(true);
  sources.selectedSource.kind = 'group';
  expect(press('G', { ...primary, shiftKey: true })).toBe(false);
  expect(sources.ungroupSelectedSource).toHaveBeenCalledOnce();
  expect(press('Delete', { ...primary })).toBe(true);
  expect(press('Delete', { shiftKey: true })).toBe(true);
  expect(press('Delete', { repeat: true })).toBe(true);
  expect(press('Delete')).toBe(false);
  expect(sources.removeSelectedSource).toHaveBeenCalledOnce();
});

it('coalesces only the same held arrow on the focused canvas and ignores modifier changes', () => {
  const { press, sources } = setup();
  expect(press('ArrowLeft')).toBe(false);
  expect(press('ArrowLeft', { repeat: true })).toBe(false);
  expect(press('ArrowLeft', { repeat: true, altKey: true })).toBe(true);
  expect(press('ArrowRight', { metaKey: true })).toBe(true);
  expect(press('ArrowUp', { altKey: true, shiftKey: true })).toBe(false);
  expect(press('ArrowDown', { shiftKey: true })).toBe(false);
  const group = sources.nudgeSelectedSources.mock.calls[0]![2];
  expect(sources.nudgeSelectedSources.mock.calls).toEqual([[-1, 0, group], [-1, 0, group], [0, 10, expect.not.stringMatching(group)]]);
  expect(sources.resizeSelectedSources).toHaveBeenCalledExactlyOnceWith(0, -10, expect.any(String));
});

it('respects the focused panel, nested controls, disabled gates, composition and cancelled keys', () => {
  const { surface, press, sources, windowShortcutsEnabled } = setup();
  surface.dataset.shortcutPanel = 'stream-sources';
  expect(press('a')).toBe(false);
  expect(sources.setSourceMenuOpen).toHaveBeenCalledExactlyOnceWith(true);
  expect(press('ArrowLeft')).toBe(true);
  expect(press('S', { shiftKey: true })).toBe(true);
  for (const tag of ['button', 'input', 'textarea']) {
    const child = document.createElement(tag);
    surface.append(child);
    child.focus();
    expect(fireEvent.keyDown(child, { key: 'Delete' })).toBe(true);
    expect(fireEvent.keyDown(child, { key: 'd', metaKey: true })).toBe(true);
  }
  surface.focus();
  surface.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
  press('Delete');
  windowShortcutsEnabled.current = false;
  expect(press('Delete')).toBe(true);
  windowShortcutsEnabled.current = true;
  const overlay = document.createElement('div');
  overlay.setAttribute('role', 'dialog');
  document.body.append(overlay);
  expect(press('Delete')).toBe(true);
  overlay.remove();
  surface.dataset.shortcutPanel = 'stream-canvas';
  sources.selectedSource.locked = true;
  expect(press('Delete')).toBe(true);
  expect(press('ArrowLeft')).toBe(true);
  sources.selectedSource.locked = false;
  sources.selectedSource.visible = false;
  expect(press('S', { shiftKey: true })).toBe(true);
  expect(sources.removeSelectedSource).not.toHaveBeenCalled();
  expect(sources.nudgeSelectedSources).not.toHaveBeenCalled();
  expect(sources.duplicateSelectedSource).not.toHaveBeenCalled();
  expect(sources.stretchSource).not.toHaveBeenCalled();
});
