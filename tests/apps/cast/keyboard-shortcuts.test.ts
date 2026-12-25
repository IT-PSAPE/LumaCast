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
  activate: vi.fn(),
  take: vi.fn(),
  next: vi.fn(),
  previous: vi.fn(),
  deleteSlide: vi.fn(async () => undefined),
  palette: vi.fn(),
  clear: vi.fn(),
  setWorkbenchMode: vi.fn(),
  setSettingsTab: vi.fn(),
  mode: 'show',
  overlay: [] as string[],
  assistantOpen: false,
  toggleAssistant: vi.fn(),
}));

vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ setStatusText: vi.fn(), undo: vi.fn(), redo: vi.fn() }),
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    slides: [{ id: 'slide' }], currentSlide: { id: 'slide' },
    activateSlide: fixture.activate, takeSlide: fixture.take, goNext: fixture.next,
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
vi.mock('../../../apps/cast/renderer/features/agent', () => ({
  useAgentChatOpen: () => fixture.assistantOpen,
  useAgentChatActions: () => ({ toggle: fixture.toggleAssistant }),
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
  useWorkbench: () => ({ state: { workbenchMode: fixture.mode }, actions: { setWorkbenchMode: fixture.setWorkbenchMode, setSettingsTab: fixture.setSettingsTab }, overlayStack: { stack: fixture.overlay } }),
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
  fixture.overlay = [];
  fixture.assistantOpen = false;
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
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
  expect(press(target, ' ').defaultPrevented).toBe(false);
  expect(fixture.take).not.toHaveBeenCalled();
});

it('claims Enter before a local handler stops propagation', () => {
  const target = addTarget('button');
  target.addEventListener('keydown', (event) => event.stopPropagation());
  press(target, 'Enter');
  expect(fixture.take).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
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
  expect(consumeLiveMenuClaim(command)).toBe(false);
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
  expect(consumeLiveMenuClaim('playback.nextSlide')).toBe(false);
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
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
  press(target, 'Backspace');
  expect(consumeLiveMenuClaim('edit.delete')).toBe(false);
  expect(press(target, 'k', { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(consumeLiveMenuClaim('view.openCommandPalette')).toBe(true);
  expect(fixture.take).not.toHaveBeenCalled();
  expect(fixture.deleteSlide).not.toHaveBeenCalled();
  expect(fixture.palette).not.toHaveBeenCalled();
});

it('routes Show keys from the browser without acting on unrelated buttons', () => {
  const surface = addTarget('div', { 'data-shortcut-panel': 'slide-browser', tabindex: '-1' });
  const tile = document.createElement('div');
  tile.setAttribute('role', 'button');
  tile.tabIndex = 0;
  surface.append(tile);
  expect(press(surface, 'Enter').defaultPrevented).toBe(true);
  expect(press(surface, ' ').defaultPrevented).toBe(true);
  expect(fixture.take).toHaveBeenCalledTimes(2);
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
  expect(press(surface, 'ArrowRight').defaultPrevented).toBe(true);
  expect(fixture.next).toHaveBeenCalledOnce();
  expect(consumeLiveMenuClaim('playback.nextSlide')).toBe(false);
  expect(press(surface, 'ArrowLeft').defaultPrevented).toBe(true);
  expect(fixture.previous).toHaveBeenCalledOnce();
  expect(press(tile, 'ArrowRight').defaultPrevented).toBe(false);
  expect(press(tile, 'Backspace').defaultPrevented).toBe(false);
  expect(fixture.deleteSlide).not.toHaveBeenCalled();
  expect(press(tile, 'k', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(fixture.palette).toHaveBeenCalledOnce();
});

it('routes arrows and digits from Show slides but protects nested actions and drag gestures', () => {
  const browser = addTarget('section', { 'data-shortcut-panel': 'slide-browser', tabindex: '-1' });
  const slide = addTarget('div', { role: 'button', tabindex: '0', 'data-show-slide': 'slide' });
  const nested = document.createElement('button');
  browser.append(slide);
  slide.append(nested);
  slide.focus();
  expect(press(slide, 'ArrowRight', { shiftKey: true }).defaultPrevented).toBe(false);
  expect(press(slide, 'ArrowLeft', { repeat: true }).defaultPrevented).toBe(false);
  expect(press(nested, 'ArrowRight').defaultPrevented).toBe(false);
  expect(press(nested, '1').defaultPrevented).toBe(false);
  browser.setAttribute('data-sortable-dragging', '');
  expect(press(slide, 'ArrowRight').defaultPrevented).toBe(false);
  expect(press(slide, '1').defaultPrevented).toBe(false);
  browser.removeAttribute('data-sortable-dragging');
  expect(fixture.activate).not.toHaveBeenCalled();
  expect(fixture.next).not.toHaveBeenCalled();
  expect(fixture.previous).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(slide);
  expect(press(slide, '1').defaultPrevented).toBe(true);
  expect(fixture.activate).toHaveBeenCalledWith(0);
  expect(document.activeElement).toBe(browser);
  slide.focus();
  expect(press(slide, 'ArrowRight').defaultPrevented).toBe(true);
  expect(fixture.next).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(browser);
});

it('keeps Space on a checkbox inside the slide browser', () => {
  const browser = addTarget('div', { 'data-shortcut-panel': 'slide-browser', tabindex: '-1' });
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  browser.append(checkbox);
  expect(press(checkbox, ' ').defaultPrevented).toBe(false);
  expect(fixture.take).not.toHaveBeenCalled();
  expect(press(checkbox, '3', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(fixture.setWorkbenchMode).toHaveBeenCalledWith('item-editor');
});

it('does not advance Show for modified or repeated browser arrows', () => {
  const browser = addTarget('div', { 'data-shortcut-panel': 'slide-browser', tabindex: '-1' });
  expect(press(browser, 'ArrowRight', { shiftKey: true }).defaultPrevented).toBe(false);
  expect(press(browser, 'ArrowLeft', { shiftKey: true }).defaultPrevented).toBe(false);
  expect(press(browser, 'ArrowRight', { repeat: true }).defaultPrevented).toBe(false);
  expect(press(browser, 'ArrowLeft', { repeat: true }).defaultPrevented).toBe(false);
  expect(fixture.next).not.toHaveBeenCalled();
  expect(fixture.previous).not.toHaveBeenCalled();
});

it('keeps playback disabled in Settings and honors an explicit menu command without a keydown', () => {
  cleanup();
  fixture.mode = 'settings';
  renderHook(useKeyboardShortcuts);
  const target = addTarget('button');
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
  press(target, 'Enter');
  expect(fixture.take).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim('playback.takeSlide')).toBe(false);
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
  expect(fixture.clear).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim('playback.clearAllLayers')).toBe(false);
});

it('claims the native Delete echo when the context trigger handles the key', () => {
  const onDelete = vi.fn();
  const view = render(createElement(ContextMenu.Root, null, createElement(ContextRow, { onDelete })));
  const row = view.getByRole('button', { name: 'Row' });
  row.focus();
  expect(press(row, 'Delete').defaultPrevented).toBe(true);
  expect(onDelete).toHaveBeenCalledOnce();
  expect(fixture.deleteSlide).not.toHaveBeenCalled();
  expect(consumeLiveMenuClaim('edit.delete')).toBe(false);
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
    expect(consumeLiveMenuClaim('edit.delete')).toBe(false);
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
  expect(consumeLiveMenuClaim('playback.clearAllLayers')).toBe(false);
});

it('switches pages and opens Shortcuts with exact platform modifiers', () => {
  const panel = addTarget('div', { 'data-shortcut-panel': 'slide-browser', 'data-shortcuts-scope': 'ignore', tabindex: '-1' });
  expect(press(panel, '2', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(fixture.setWorkbenchMode).toHaveBeenCalledWith('stream');
  expect(press(panel, '/', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(fixture.setSettingsTab).toHaveBeenCalledWith('shortcuts');
  expect(fixture.setWorkbenchMode).toHaveBeenCalledWith('settings');
  expect(press(panel, '2', { ctrlKey: true, metaKey: true }).defaultPrevented).toBe(false);
  expect(press(panel, '2', { metaKey: true }).defaultPrevented).toBe(false);
  expect(press(panel, '/', { ctrlKey: true, altKey: true }).defaultPrevented).toBe(false);
  expect(fixture.setWorkbenchMode).toHaveBeenCalledTimes(2);
});

it.each(['show', 'stream', 'settings'])('opens Settings once with Mod+, from %s', (mode) => {
  cleanup();
  fixture.mode = mode;
  renderHook(useKeyboardShortcuts);
  const panel = addTarget('div', { 'data-shortcut-panel': mode === 'show' ? 'slide-browser' : 'assets', 'data-shortcuts-scope': 'ignore', tabindex: '-1' });
  expect(press(panel, ',', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(fixture.setWorkbenchMode).toHaveBeenCalledExactlyOnceWith('settings');
  expect(fixture.setSettingsTab).not.toHaveBeenCalled();
  expect(menuCommandClaimRegistry.consume('app.openSettings')).toBe(true);
  expect(menuCommandClaimRegistry.consume('app.openSettings')).toBe(false);
  expect(press(panel, ',', { ctrlKey: true, repeat: true }).defaultPrevented).toBe(false);
  expect(press(panel, ',', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
  expect(fixture.setWorkbenchMode).toHaveBeenCalledTimes(1);
});

it('leaves app-wide page and Settings keys to an active drag', () => {
  const panel = addTarget('div', { 'data-shortcut-panel': 'slide-browser', tabindex: '-1' });
  const drag = addTarget('span', { 'data-sortable-dragging': '' });
  expect(press(panel, ',', { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(press(panel, '2', { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(fixture.setWorkbenchMode).not.toHaveBeenCalled();
  drag.remove();
  expect(press(panel, ',', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(fixture.setWorkbenchMode).toHaveBeenCalledExactlyOnceWith('settings');
});

it('cycles marked panels with F6 even when a panel ignores other shortcuts', () => {
  const browser = addTarget('div', { 'data-shortcut-panel': 'slide-browser', tabindex: '-1' });
  const playlist = addTarget('div', { 'data-shortcut-panel': 'playlist', 'data-shortcuts-scope': 'ignore', tabindex: '-1' });
  browser.focus();
  expect(press(browser, 'F6').defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(playlist);
  expect(press(playlist, 'F6', { shiftKey: true }).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(browser);
});

it('claims an unsupported Edit menu chord before a panel stops propagation', () => {
  const panel = addTarget('div', { 'data-shortcut-panel': 'playlist', 'data-shortcuts-scope': 'ignore', tabindex: '-1' });
  panel.addEventListener('keydown', (event) => event.stopPropagation());
  press(panel, 'd', { ctrlKey: true });
  expect(menuCommandClaimRegistry.consume('edit.duplicate')).toBe(true);
  expect(fixture.deleteSlide).not.toHaveBeenCalled();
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

it.each(['show', 'stream', 'settings', 'automation-editor'])('opens and closes the assistant with Mod+J from %s, also while typing', (mode) => {
  cleanup();
  fixture.mode = mode;
  const view = renderHook(useKeyboardShortcuts);
  expect(press(document.body, 'j', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(press(addTarget('textarea'), 'j', { ctrlKey: true }).defaultPrevented).toBe(true);
  expect(fixture.toggleAssistant).toHaveBeenCalledTimes(2);

  // The open chat is itself the top overlay, and its text field has focus.
  fixture.assistantOpen = true;
  fixture.overlay = ['agent-chat'];
  view.rerender();
  press(addTarget('textarea'), 'j', { ctrlKey: true });
  expect(fixture.toggleAssistant).toHaveBeenCalledTimes(3);
});

it('leaves Mod+J alone behind a dialog, while held, and with other modifiers', () => {
  press(document.body, 'j', { ctrlKey: true, repeat: true });
  press(document.body, 'j', { ctrlKey: true, shiftKey: true });
  press(document.body, 'j', { ctrlKey: true, altKey: true });
  press(document.body, 'j');
  cleanup();
  fixture.overlay = ['dialog'];
  const view = renderHook(useKeyboardShortcuts);
  press(document.body, 'j', { ctrlKey: true });
  fixture.assistantOpen = true;
  fixture.overlay = ['agent-chat', 'dialog'];
  view.rerender();
  press(document.body, 'j', { ctrlKey: true });
  expect(fixture.toggleAssistant).not.toHaveBeenCalled();
});
