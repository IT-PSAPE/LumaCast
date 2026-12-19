// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import { ConfirmProvider } from '@lumacast/ui';
import { ElementLayersPanel } from '../../../apps/cast/renderer/screens/shared/element-layers-panel';
import { ResourceList } from '../../../apps/cast/renderer/screens/shared/resource-list';
import { ResourceListItem } from '../../../apps/cast/renderer/screens/shared/resource-list-item';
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
function ResourcesHarness({ empty = false }: { empty?: boolean }) {
  return <ConfirmProvider><ResourceList
    items={empty ? [] : resources} currentId="one" scope="inspector-test" ariaLabel="Resources"
    reorder={calls.reorder} onOpen={calls.open}
    renderRow={(item, row) => <ResourceListItem {...row} id={item.id} name={item.name} noun="stage"
      preview={{ width: 1920, height: 1080, background: null, elements: [] }}
      onDuplicate={calls.duplicate} onDelete={calls.remove} onRename={calls.rename} renameOnDoubleClick />}
  /></ConfirmProvider>;
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('editor layers', () => {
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
  it('uses the row actions for F2, Mod+D, Delete, and the focused menu', async () => {
    render(<ResourcesHarness />);
    const row = screen.getByRole('button', { name: /One/ });
    act(() => row.focus());
    fireEvent.keyDown(row, { key: 'F2' });
    expect(calls.rename).toHaveBeenCalledWith('one');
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
    expect(calls.rename).toHaveBeenCalledWith('three');
    fireEvent.contextMenu(screen.getByText('Three').closest('[role="button"]')!, { clientX: 30, clientY: 30 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    expect(calls.duplicate).toHaveBeenCalledWith('three');
  }, 30000);
});
