// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { menuCommandClaimRegistry } from '@lumacast/commands';
import { useKeyboardShortcuts } from '../../../apps/cast/renderer/application/use-keyboard-shortcuts';
import { ContextMenu, useContextMenuTrigger } from '../../../packages/ui/src/context-menu';
import { useMultiSelectionKeyHandler } from '../../../packages/selection/src/use-multi-selection';
import {
  consumeLiveMenuClaim,
  noteMenuCommandKeydown,
  resetMenuCommandKeydownHistory,
} from '../../../apps/cast/renderer/utils/menu-editable';

const fixture = vi.hoisted(() => ({
  take: vi.fn(),
  next: vi.fn(),
  previous: vi.fn(),
  deleteSlide: vi.fn(async () => undefined),
  palette: vi.fn(),
  clear: vi.fn(),
  mode: 'show',
}));

vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ setStatusText: vi.fn(), undo: vi.fn(), redo: vi.fn() }),
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    slides: [{ id: 'slide' }], currentSlide: { id: 'slide' },
    activateSlide: vi.fn(), takeSlide: fixture.take, goNext: fixture.next,
    goPrev: fixture.previous, deleteSlide: fixture.deleteSlide,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({
    selectedElementId: null, effectiveElements: [], selectElements: vi.fn(),
    clearSelection: vi.fn(), deleteSelected: vi.fn(), nudgeSelection: vi.fn(),
    copySelection: vi.fn(), cutSelection: vi.fn(), pasteSelection: vi.fn(),
    duplicateSelection: vi.fn(), groupSelection: vi.fn(), ungroupSelection: vi.fn(),
    undo: vi.fn(), redo: vi.fn(),
  }),
}));
vi.mock('../../../apps/cast/renderer/features/items', () => ({
  useDeckBrowser: () => ({ setSlideBrowserMode: vi.fn() }),
}));
vi.mock('../../../apps/cast/renderer/hooks/use-clear-all-output', () => ({
  useClearAllOutput: () => fixture.clear,
}));
vi.mock('../../../apps/cast/renderer/contexts/command-palette-context', () => ({
  useCommandPalette: () => ({ open: fixture.palette }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: fixture.mode }, overlayStack: { stack: [] } }),
}));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({ castApi: {} }));

function addTarget(tag: string, attributes: Record<string, string> = {}): HTMLElement {
  const target = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) target.setAttribute(name, value);
  document.body.append(target);
  return target;
}

function press(target: HTMLElement, key: string, options: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  fireEvent(target, event);
  return event;
}

beforeEach(() => {
  vi.clearAllMocks();
  fixture.mode = 'show';
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
  window.addEventListener('keydown', noteMenuCommandKeydown, true);
  renderHook(useKeyboardShortcuts);
});

afterEach(() => {
  cleanup();
  window.removeEventListener('keydown', noteMenuCommandKeydown, true);
  document.body.replaceChildren();
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
});

it.each<[string, Record<string, string>]>([
  ['button', {}],
  ['a', { href: '#settings' }],
  ['div', { role: 'button', tabindex: '0' }],
  ['div', { role: 'tab', tabindex: '0' }],
  ['div', { role: 'menuitem', tabindex: '0' }],
])('leaves activation of %s controls to the control', (tag, attributes) => {
  const target = addTarget(tag, attributes);
  expect(press(target, 'Enter').defaultPrevented).toBe(false);
  expect(fixture.take).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(true);
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
  expect(press(target, ' ').defaultPrevented).toBe(false);
  expect(fixture.take).not.toHaveBeenCalled();
});

it('claims Enter before a local handler stops propagation', () => {
  const target = addTarget('button');
  target.addEventListener('keydown', (event) => event.stopPropagation());
  press(target, 'Enter');
  expect(fixture.take).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(true);
});

it.each([
  ['Enter', 'playback.takeSlide'],
  ['Delete', 'edit.delete'],
] as const)('honors locally handled %s and suppresses its menu echo', (key, command) => {
  const tile = addTarget('div', { role: 'button', tabindex: '0' });
  const activate = vi.fn();
  tile.addEventListener('keydown', (event) => {
    event.preventDefault();
    activate();
  });
  expect(press(tile, key).defaultPrevented).toBe(true);
  expect(activate).toHaveBeenCalledOnce();
  expect(fixture.take).not.toHaveBeenCalled();
  expect(fixture.deleteSlide).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim(command)).toBe(true);
});

it.each<[string, Record<string, string>]>([
  ['select', {}],
  ['div', { role: 'slider', tabindex: '0' }],
  ['button', { role: 'radio' }],
  ['button', { role: 'tab' }],
  ['div', { role: 'listbox', tabindex: '0' }],
])('keeps navigation and typeahead in %s controls', (tag, attributes) => {
  const target = addTarget(tag, attributes);
  expect(press(target, 'ArrowRight').defaultPrevented).toBe(false);
  expect(consumeLiveMenuClaim('playback.nextSlide')).toBe(true);
  press(target, '1');
  expect(fixture.next).not.toHaveBeenCalled();
  expect(fixture.take).not.toHaveBeenCalled();
});

it.each<[string, Record<string, string>]>([
  ['input', {}],
  ['textarea', {}],
  ['div', { contenteditable: 'true' }],
])('leaves editing keys in %s fields', (tag, attributes) => {
  const target = addTarget(tag, attributes);
  expect(press(target, 'Enter').defaultPrevented).toBe(false);
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(true);
  press(target, 'Backspace');
  expect(consumeLiveMenuClaim('edit.delete')).toBe(true);
  expect(press(target, 'k', { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(consumeLiveMenuClaim('view.openCommandPalette')).toBe(true);
  expect(fixture.take).not.toHaveBeenCalled();
  expect(fixture.deleteSlide).not.toHaveBeenCalled();
  expect(fixture.palette).not.toHaveBeenCalled();
});

it('keeps bare surface Take and slide navigation, deletion and app chords from tiles', () => {
  const surface = addTarget('div');
  const tile = addTarget('div', { role: 'button', tabindex: '0' });
  expect(press(surface, 'Enter').defaultPrevented).toBe(true);
  expect(press(surface, ' ').defaultPrevented).toBe(true);
  expect(fixture.take).toHaveBeenCalledTimes(2);
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(true);
  expect(press(tile, 'ArrowRight').defaultPrevented).toBe(true);
  expect(fixture.next).toHaveBeenCalledOnce();
  expect(consumeLiveMenuClaim('playback.nextSlide')).toBe(true);
  expect(press(tile, 'ArrowLeft').defaultPrevented).toBe(true);
  expect(fixture.previous).toHaveBeenCalledOnce();
  expect(press(tile, 'Backspace').defaultPrevented).toBe(true);
  expect(fixture.deleteSlide).toHaveBeenCalledWith('slide');
  expect(press(tile, 'k', { metaKey: true }).defaultPrevented).toBe(true);
  expect(fixture.palette).toHaveBeenCalledOnce();
});

it('keeps playback disabled in Settings and honors an explicit menu command without a keydown', () => {
  cleanup();
  fixture.mode = 'settings';
  renderHook(useKeyboardShortcuts);
  const target = addTarget('button');
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
  press(target, 'Enter');
  expect(fixture.take).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(true);
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
});

function ContextRow({ onDelete, ignored = false, children }: { onDelete: () => void; ignored?: boolean; children?: ReactNode }) {
  const { ref, ...handlers } = useContextMenuTrigger({ onDelete });
  return createElement('div', {
    ...handlers, ref, role: 'button', tabIndex: 0, 'data-shortcuts-scope': ignored ? 'ignore' : undefined,
  }, 'Row', children);
}

it.each([false, true])('keeps clear separate from row deletion (ignored scope %s)', (ignored) => {
  const onDelete = vi.fn();
  const view = render(createElement(ContextMenu.Root, null, createElement(ContextRow, { onDelete, ignored })));
  const row = view.getByRole('button', { name: 'Row' });
  row.focus();
  press(row, 'Backspace', { ctrlKey: true, shiftKey: true });
  expect(onDelete).not.toHaveBeenCalled();
  expect(fixture.clear).toHaveBeenCalledTimes(ignored ? 0 : 1);
  expect(consumeLiveMenuClaim('playback.clearAllLayers')).toBe(true);
});

it('claims the native Delete echo when the context trigger handles the key', () => {
  const onDelete = vi.fn();
  const view = render(createElement(ContextMenu.Root, null, createElement(ContextRow, { onDelete })));
  const row = view.getByRole('button', { name: 'Row' });
  row.focus();
  expect(press(row, 'Delete').defaultPrevented).toBe(true);
  expect(onDelete).toHaveBeenCalledOnce();
  expect(fixture.deleteSlide).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim('edit.delete')).toBe(true);
});

it('does not delete a bin row or slide from a nested field or tile', () => {
  const onDelete = vi.fn();
  const view = render(createElement(ContextMenu.Root, null, createElement(ContextRow, { onDelete, ignored: true },
    createElement('input', { 'aria-label': 'Rename' }),
    createElement('button', null, 'Tile'),
  )));
  for (const target of [view.getByRole('textbox'), view.getByRole('button', { name: 'Tile' })]) {
    target.focus();
    expect(press(target, 'Backspace').defaultPrevented).toBe(false);
    expect(consumeLiveMenuClaim('edit.delete')).toBe(true);
  }
  expect(onDelete).not.toHaveBeenCalled();
  expect(fixture.deleteSlide).not.toHaveBeenCalled();
});

it.each(['stream', 'settings'])('claims clear without executing it in %s', (mode) => {
  cleanup();
  fixture.mode = mode;
  renderHook(useKeyboardShortcuts);
  press(addTarget('div'), 'Backspace', { ctrlKey: true, shiftKey: true });
  expect(fixture.clear).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim('playback.clearAllLayers')).toBe(true);
});

it('matches only the exact list selection chords', () => {
  const selectAll = vi.fn();
  const clearSelection = vi.fn();
  function List() {
    const onKeyDown = useMultiSelectionKeyHandler({ selectedCount: 1, selectAll, clearSelection });
    return createElement('div', { onKeyDown, tabIndex: 0 }, 'List');
  }
  const view = render(createElement(List));
  const list = view.getByText('List');
  expect(press(list, 'a', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
  press(list, 'Escape', { shiftKey: true });
  expect(selectAll).not.toHaveBeenCalled();
  expect(clearSelection).not.toHaveBeenCalled();
  press(list, 'a', { ctrlKey: true });
  press(list, 'Escape');
  expect(selectAll).toHaveBeenCalledOnce();
  expect(clearSelection).toHaveBeenCalledOnce();
});
