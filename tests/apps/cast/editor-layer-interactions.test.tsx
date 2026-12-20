// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import { ConfirmProvider } from '@lumacast/ui';
import { ElementLayersPanel } from '../../../apps/cast/renderer/screens/shared/element-layers-panel';
import { ResourceList } from '../../../apps/cast/renderer/screens/shared/resource-list';
import { ResourceListItem } from '../../../apps/cast/renderer/screens/shared/resource-list-item';
import { useEditorSaveShortcut } from '../../../apps/cast/renderer/screens/shared/use-editor-save-shortcut';
import { runFocusedMenuCommand } from '../../../apps/cast/renderer/utils/focused-menu-actions';

let canvas: Record<string, unknown>;
const calls = {
  select: vi.fn(), selectMany: vi.fn(), clear: vi.fn(), rename: vi.fn(),
  visibility: vi.fn(), lock: vi.fn(), reorder: vi.fn(async () => {}),
  open: vi.fn(), duplicate: vi.fn(), remove: vi.fn(async () => {}),
};
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({ useElements: () => canvas }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { platform: 'darwin' } }));
vi.mock('@renderer/components/display/lazy-scene-stage', () => ({
  LazySceneStage: () => <span>Scene preview</span>,
}));
vi.mock('@renderer/hooks/use-media-proxy-map', () => ({ useMediaProxyMap: () => new Map() }));

function element(id: string, name: string): SlideElement {
  return {
    id, slideId: 'slide', type: 'text', x: 0, y: 0, width: 100, height: 50,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
    payload: { text: name, fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' },
  };
}
const layers = [element('a', 'First'), element('b', 'Second'), element('c', 'Third')];

function LayersHarness() {
  const [elements, setElements] = useState(layers);
  const [ids, setIds] = useState<string[]>([]);
  canvas = {
    effectiveElements: elements, selectedElementIds: ids,
    selectElement: (id: string) => { calls.select(id); setIds([id]); },
    selectElements: (next: string[]) => { calls.selectMany(next); setIds(next); },
    clearSelection: () => { calls.clear(); setIds([]); },
    reorderElements: calls.reorder,
    renameElement: (id: string, name: string) => {
      calls.rename(id, name);
      setElements((current) => current.map((entry) => entry.id === id ? { ...entry, payload: { ...entry.payload, name } } : entry));
    },
    toggleElementVisibility: (id: string, visible: boolean) => {
      calls.visibility(id, visible);
      setElements((current) => current.map((entry) => entry.id === id ? { ...entry, payload: { ...entry.payload, visible } } : entry));
    },
    toggleElementLock: (id: string, locked: boolean) => {
      calls.lock(id, locked);
      setElements((current) => current.map((entry) => entry.id === id ? { ...entry, payload: { ...entry.payload, locked } } : entry));
    },
  };
  return <ElementLayersPanel emptyMessage="No layers" />;
}

const resources = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }, { id: 'three', name: 'Three' }];
function ResourcesHarness({ empty = false, currentId = 'one', label = 'Resources' }: { empty?: boolean; currentId?: string | null; label?: string }) {
  return <ConfirmProvider><ResourceList
    items={empty ? [] : resources} currentId={currentId} scope={label} ariaLabel={label}
    reorder={calls.reorder} onOpen={calls.open}
    renderRow={(item, row) => <ResourceListItem {...row} id={item.id} name={item.name} noun="stage"
      preview={{ width: 1920, height: 1080, background: null, elements: [] }}
      onDuplicate={calls.duplicate} onDelete={calls.remove} onRename={calls.rename} />}
  /></ConfirmProvider>;
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('editor layers', () => {
  it('leaves Escape to the keyboard drag without changing selection or editing the layer', () => {
    render(<LayersHarness />);
    const row = screen.getByRole('button', { name: 'Second' });
    fireEvent.click(row);
    row.dataset.sortableDragging = '';
    expect(fireEvent.keyDown(row, { key: 'Escape' })).toBe(true);
    fireEvent.keyDown(row, { key: 'a', metaKey: true });
    fireEvent.keyDown(row, { key: ' ', shiftKey: true });
    for (const key of ['h', 'l', '[', 'F2']) fireEvent.keyDown(row, { key });
    expect(calls.clear).not.toHaveBeenCalled();
    expect(calls.selectMany).not.toHaveBeenCalled();
    expect(calls.visibility).not.toHaveBeenCalled();
    expect(calls.lock).not.toHaveBeenCalled();
    expect(calls.reorder).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    delete row.dataset.sortableDragging;
    fireEvent.keyDown(row, { key: 'Escape' });
    expect(calls.clear).toHaveBeenCalledOnce();
  });

  it.each(['Enter', 'Escape'])('returns focus to the layer on %s so H immediately hides it', async (key) => {
    render(<LayersHarness />);
    const row = screen.getByRole('button', { name: 'Second' });
    row.focus();
    fireEvent.keyDown(row, { key: 'F2' });
    const input = screen.getByRole('textbox', { name: 'Layer name' });
    fireEvent.change(input, { target: { value: 'New name' } });
    for (const guard of [{ repeat: true }, { isComposing: true }, { shiftKey: true }]) {
      fireEvent.keyDown(input, { key, ...guard });
      expect(document.activeElement).toBe(input);
    }
    fireEvent.keyDown(input, { key });
    await act(async () => {});
    expect(document.activeElement).toBe(row);
    expect(calls.rename).toHaveBeenCalledTimes(key === 'Enter' ? 1 : 0);
    expect(calls.clear).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: 'h' });
    expect(calls.visibility).toHaveBeenCalledWith('b', false);
  });

  it('commits a layer rename on blur and leaves focus on the next control', async () => {
    render(<LayersHarness />);
    const row = screen.getByRole('button', { name: 'Second' });
    const lock = screen.getAllByRole('button', { name: 'Lock layer' })[0];
    fireEvent.keyDown(row, { key: 'F2' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Layer name' }), { target: { value: 'Saved' } });
    await act(async () => lock.focus());
    expect(calls.rename).toHaveBeenCalledExactlyOnceWith('b', 'Saved');
    expect(document.activeElement).toBe(lock);
  });

  it('toggles only the focused layer with Shift+Space and keeps Shift+click for ranges', () => {
    render(<LayersHarness />);
    fireEvent.click(screen.getByText('Third'));
    const row = screen.getByRole('button', { name: 'First' });
    row.focus();
    for (const guard of [{ repeat: true }, { isComposing: true }, { ctrlKey: true }]) {
      fireEvent.keyDown(row, { key: ' ', shiftKey: true, ...guard });
    }
    expect(calls.selectMany).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: ' ', shiftKey: true });
    expect(calls.selectMany).toHaveBeenLastCalledWith(['c', 'a']);
    fireEvent.keyDown(row, { key: ' ', shiftKey: true });
    expect(calls.selectMany).toHaveBeenLastCalledWith(['c']);
    fireEvent.click(screen.getByText('Third'), { shiftKey: true });
    expect(calls.selectMany).toHaveBeenLastCalledWith(['c', 'b', 'a']);
  });

  it('renames, locks, hides, and reorders the focused layer with exact keys', () => {
    render(<LayersHarness />);
    const row = screen.getByText('Second').closest('[data-layer-id]') as HTMLElement;
    const surface = within(row).getByRole('button', { name: /Second/ });
    fireEvent.keyDown(surface, { key: '[', repeat: true });
    expect(calls.reorder).not.toHaveBeenCalled();
    fireEvent.keyDown(surface, { key: '[' });
    expect(calls.reorder).toHaveBeenCalledWith(['b', 'a', 'c']);
    fireEvent.keyDown(surface, { key: 'l', ctrlKey: true });
    expect(calls.lock).not.toHaveBeenCalled();
    fireEvent.keyDown(surface, { key: 'l' });
    expect(calls.lock).toHaveBeenCalledWith('b', true);
    fireEvent.keyDown(surface, { key: 'h' });
    expect(calls.visibility).toHaveBeenCalledWith('b', false);
    fireEvent.keyDown(surface, { key: 'F2' });
    expect(screen.getByRole('textbox', { name: 'Layer name' })).toBeTruthy();
  });

  it('selects ranges, toggles visibility and lock, and commits or cancels names', () => {
    render(<LayersHarness />);
    const third = screen.getByText('Third');
    const first = screen.getByText('First');
    fireEvent.click(third);
    expect(calls.select).toHaveBeenCalledWith('c');
    fireEvent.click(first, { shiftKey: true });
    expect(calls.selectMany).toHaveBeenCalledWith(['c', 'b', 'a']);
    fireEvent.click(screen.getByText('Second'), { ctrlKey: true });
    expect(calls.selectMany).toHaveBeenLastCalledWith(['c', 'a']);
    const row = third.closest('.group') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Lock layer' }));
    expect(calls.lock).toHaveBeenCalledWith('c', true);
    fireEvent.click(within(row).getByRole('button', { name: 'Hide layer' }));
    expect(calls.visibility).toHaveBeenCalledWith('c', false);
    fireEvent.click(within(row).getByRole('button', { name: 'Show layer' }));
    expect(calls.visibility).toHaveBeenLastCalledWith('c', true);
    fireEvent.doubleClick(first);
    const input = screen.getByRole('textbox', { name: 'Layer name' });
    fireEvent.change(input, { target: { value: 'Discarded' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(calls.rename).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByText('First'));
    const renamed = screen.getByRole('textbox', { name: 'Layer name' });
    fireEvent.change(renamed, { target: { value: 'Renamed' } });
    fireEvent.keyDown(renamed, { key: 'Enter' });
    expect(calls.rename).toHaveBeenCalledWith('a', 'Renamed');
    const panel = screen.getByText('Renamed').closest('[data-shortcut-panel="layers"]')!;
    fireEvent.keyDown(panel, { key: 'a', metaKey: true });
    expect(calls.selectMany).toHaveBeenLastCalledWith(['c', 'b', 'a']);
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(calls.clear).toHaveBeenCalled();
  }, 30000);

  it('limits select all and clear to exact keys on the panel, leaving child controls alone', () => {
    render(<LayersHarness />);
    const panel = screen.getByLabelText('Layers');
    const lockButton = screen.getAllByRole('button', { name: 'Lock layer' })[0];
    for (const modifiers of [
      { ctrlKey: true }, { metaKey: true, ctrlKey: true }, { metaKey: true, shiftKey: true }, { metaKey: true, altKey: true },
    ]) fireEvent.keyDown(panel, { key: 'a', ...modifiers });
    expect(calls.selectMany).not.toHaveBeenCalled();
    fireEvent.keyDown(lockButton, { key: 'a', metaKey: true });
    expect(calls.selectMany).not.toHaveBeenCalled();
    fireEvent.keyDown(panel, { key: 'a', metaKey: true });
    expect(calls.selectMany).toHaveBeenCalledOnce();
    fireEvent.keyDown(panel, { key: 'Escape', shiftKey: true });
    fireEvent.keyDown(lockButton, { key: 'Escape' });
    expect(calls.clear).not.toHaveBeenCalled();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(calls.clear).toHaveBeenCalledOnce();
  });

  it('shows the empty layer state', () => {
    canvas = { effectiveElements: [], selectedElementIds: [] };
    render(<ElementLayersPanel emptyMessage="No layers" />);
    expect(screen.getByText('No layers')).toBeTruthy();
  });
});

describe('resource rows', () => {
  it('navigates only the focused theme family and moves selection, focus and actions together', () => {
    render(<><ResourcesHarness label="Presentation" /><ResourcesHarness label="Lyrics" /></>);
    const lyrics = within(screen.getByRole('grid', { name: 'Lyrics' }));
    const first = lyrics.getByRole('button', { name: /One/ });
    const second = lyrics.getByRole('button', { name: /Two/ });
    act(() => first.focus());
    fireEvent.click(first);
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(calls.open.mock.calls).toEqual([['one'], ['two']]);
    expect(document.activeElement).toBe(second);
    expect(first.getAttribute('aria-selected')).toBe('false');
    expect(second.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(second, { key: 'd', metaKey: true });
    expect(calls.duplicate.mock.calls).toEqual([['two']]);
    fireEvent.keyDown(second, { key: 'ArrowDown' });
    expect(calls.open).toHaveBeenLastCalledWith('three');
  });

  it('uses the first available row if the current item is missing and leaves empty lists alone', () => {
    const view = render(<ResourcesHarness currentId="missing" />);
    const panel = screen.getByRole('grid', { name: 'Resources' });
    fireEvent.keyDown(panel, { key: 'ArrowUp' });
    expect(calls.open).toHaveBeenCalledWith('one');
    view.rerender(<ResourcesHarness empty currentId={null} />);
    expect(fireEvent.keyDown(panel, { key: 'ArrowDown' })).toBe(true);
    expect(calls.open).toHaveBeenCalledTimes(1);
  });

  it('leaves modified arrows, nested controls, ignored regions and drag navigation alone', () => {
    render(<ResourcesHarness />);
    const row = screen.getByRole('button', { name: /One/ });
    for (const modifiers of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }]) {
      fireEvent.keyDown(row, { key: 'ArrowDown', ...modifiers });
    }
    for (const tag of ['input', 'button', 'span']) {
      const child = document.createElement(tag);
      row.append(child);
      fireEvent.keyDown(child, { key: 'ArrowDown' });
    }
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    row.dataset.shortcutsScope = 'ignore';
    fireEvent.keyDown(row, { key: 'ArrowDown' });
    delete row.dataset.shortcutsScope;
    row.dataset.sortableDragging = '';
    expect(fireEvent.keyDown(row, { key: 'ArrowDown' })).toBe(true);
    fireEvent.keyDown(row, { key: 'a', metaKey: true });
    expect(screen.getByRole('button', { name: /Two/ }).getAttribute('aria-selected')).toBe('false');
    expect(calls.open).not.toHaveBeenCalled();
  });

  it('toggles just the focused resource with Shift+Space without opening or dragging it', () => {
    render(<ResourcesHarness />);
    const first = screen.getByRole('button', { name: /One/ });
    const second = screen.getByRole('button', { name: /Two/ });
    fireEvent.click(first);
    act(() => second.focus());
    fireEvent.click(second, { metaKey: true });
    expect(second.getAttribute('aria-selected')).toBe('true');
    const toggle = { key: ' ', code: 'Space', shiftKey: true };
    expect(fireEvent.keyDown(second, toggle)).toBe(false);
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(second.getAttribute('aria-selected')).toBe('false');
    fireEvent.keyDown(second, { ...toggle, repeat: true });
    fireEvent.keyDown(second, { ...toggle, metaKey: true });
    fireEvent.keyDown(second, { ...toggle, isComposing: true });
    fireEvent.keyDown(screen.getByText('Two'), toggle);
    second.dataset.sortableDragging = '';
    fireEvent.keyDown(second, toggle);
    expect(second.getAttribute('aria-selected')).toBe('false');
    expect(calls.open.mock.calls).toEqual([['one']]);
    expect(calls.reorder).not.toHaveBeenCalled();
  });

  it('saves a pending draft from a clicked resource while respecting text, dialog and drag ownership', () => {
    canvas = {};
    const save = vi.fn(async () => {});
    renderHook(() => useEditorSaveShortcut('overlay-editor', save, true, false,
      { canUndo: false, canRedo: false, undoDraft: vi.fn(), redoDraft: vi.fn() }));
    render(<ResourcesHarness />);
    const row = screen.getByRole('button', { name: /One/ });
    act(() => row.focus());
    fireEvent.click(row);
    const shortcut = { key: 's', metaKey: true };
    expect(fireEvent.keyDown(row, shortcut)).toBe(false);
    expect(save).toHaveBeenCalledOnce();
    const input = document.createElement('input');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const ignored = document.createElement('div');
    ignored.dataset.shortcutsScope = 'ignore';
    row.append(input, dialog, ignored);
    for (const target of [input, dialog, ignored]) fireEvent.keyDown(target, shortcut);
    row.dataset.sortableDragging = '';
    fireEvent.keyDown(row, shortcut);
    expect(save).toHaveBeenCalledOnce();
  });

  it('uses the row actions for F2, Mod+D, Delete, and the focused menu', async () => {
    render(<ResourcesHarness />);
    const row = screen.getByRole('button', { name: /One/ });
    act(() => row.focus());
    fireEvent.keyDown(row, { key: 'F2' });
    const field = screen.getByRole('textbox', { name: 'Rename stage One' });
    fireEvent.change(field, { target: { value: 'Discard' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(calls.rename).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: 'd', metaKey: true, ctrlKey: true });
    expect(calls.duplicate).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: 'd', metaKey: true });
    expect(calls.duplicate).toHaveBeenCalledWith('one');
    await act(async () => { expect(await runFocusedMenuCommand(row, 'edit.duplicate')).toBe(true); });
    expect(calls.duplicate).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(row, { key: 'Delete' });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(calls.remove).not.toHaveBeenCalled();
  });

  it('registers select all and clear selection only for the focused resource panel', async () => {
    render(<ResourcesHarness />);
    const panel = screen.getByRole('grid', { name: 'Resources' });
    const row = screen.getByRole('button', { name: /One/ });
    act(() => row.focus());
    await act(async () => { expect(await runFocusedMenuCommand(row, 'edit.selectAll')).toBe(true); });
    await act(async () => { expect(await runFocusedMenuCommand(row, 'edit.clearSelection')).toBe(true); });
    expect(await runFocusedMenuCommand(document.body, 'edit.selectAll')).toBe(false);
    const child = document.createElement('button');
    panel.append(child);
    act(() => child.focus());
    expect(await runFocusedMenuCommand(child, 'edit.selectAll')).toBe(false);
    child.remove();
  });

  it('keeps resource selection keys exact and away from child buttons', () => {
    render(<ResourcesHarness />);
    const panel = screen.getByRole('grid', { name: 'Resources' });
    for (const modifiers of [
      { ctrlKey: true }, { metaKey: true, ctrlKey: true }, { metaKey: true, shiftKey: true },
    ]) fireEvent.keyDown(panel, { key: 'a', ...modifiers });
    expect(fireEvent.keyDown(panel, { key: 'a', metaKey: true })).toBe(false);
    const child = document.createElement('button');
    panel.append(child);
    fireEvent.keyDown(child, { key: 'Escape' });
    expect(fireEvent.keyDown(panel, { key: 'Escape', shiftKey: true })).toBe(true);
    child.remove();
  });

  it('opens only unmodified selections and confirms bulk removal', async () => {
    render(<ResourcesHarness />);
    fireEvent.click(screen.getByText('One'));
    expect(calls.open).toHaveBeenCalledWith('one');
    fireEvent.click(screen.getByText('Two'), { ctrlKey: true });
    expect(calls.open).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(screen.getByText('Two').closest('[role="button"]')!, { clientX: 30, clientY: 30 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete 2 stages' }));
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    fireEvent.click(cancel);
    expect(calls.remove).not.toHaveBeenCalled();
    fireEvent.contextMenu(screen.getByText('Two').closest('[role="button"]')!, { clientX: 30, clientY: 30 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete 2 stages' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await act(async () => {});
    expect(calls.remove).toHaveBeenCalledTimes(2);
    expect(calls.remove).toHaveBeenCalledWith('one');
    expect(calls.remove).toHaveBeenCalledWith('two');
  }, 30000);

  it('renames a resource by its caption and duplicates its context selection', async () => {
    render(<ResourcesHarness />);
    fireEvent.doubleClick(screen.getByText('Three'));
    const field = screen.getByRole('textbox', { name: 'Rename stage Three' });
    fireEvent.change(field, { target: { value: '  Three updated  ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(calls.rename).toHaveBeenCalledExactlyOnceWith('three', 'Three updated');
    fireEvent.contextMenu(screen.getByText('Three').closest('[role="button"]')!, { clientX: 30, clientY: 30 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    expect(calls.duplicate).toHaveBeenCalledWith('three');
  }, 30000);
});
