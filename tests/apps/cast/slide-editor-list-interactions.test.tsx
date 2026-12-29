// @vitest-environment jsdom
import { createRef, useEffect, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu, ConfirmProvider } from '@lumacast/ui';
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import type { RenderScene, SlideElement } from '@lumacast/composition';
import { ItemEditorSlideList } from '../../../apps/cast/renderer/screens/item-editor/item-editor-slide-list';
import { runFocusedMenuCommand } from '@renderer/utils/focused-menu-actions';
import { SlideTile } from '../../../apps/cast/renderer/screens/item-editor/slide-tile';
import { SlideTileBody } from '../../../apps/cast/renderer/screens/item-editor/slide-tile-body';
import { SlideActionsMenu } from '../../../apps/cast/renderer/screens/shared/slide-actions-menu';
import { SortableLayerRow } from '../../../apps/cast/renderer/screens/shared/sortable-layer-row';
import type { SortableListRootProps } from '../../../apps/cast/renderer/components/layout/sortable-list';

const calls = {
  select: vi.fn(), duplicate: vi.fn(async () => {}), remove: vi.fn(async () => {}),
  move: vi.fn(async () => {}), reorder: vi.fn(async () => {}), blanks: vi.fn(async () => {}),
  rename: vi.fn(), visibility: vi.fn(), lock: vi.fn(), dragKey: vi.fn(), scroll: vi.fn(),
};
const slides = [
  { id: 'a', tagId: 'blue' }, { id: 'b' }, { id: 'c' }, { id: 'blank', runtimeBlank: true },
];
const scene: RenderScene = {
  width: 1920, height: 1080, nodes: [],
  slide: {
    id: 'a', presentationId: null, lyricId: 'item', presentationThemeId: null, lyricThemeId: null,
    overlayThemeId: null, overlayId: null, stageId: null, kind: 'lyric', width: 1920, height: 1080,
    notes: '', order: 0, backgroundSource: 'local', createdAt: '', updatedAt: '',
  },
};
let screenValue: Record<string, unknown>;
let drag: SortableListRootProps;
let menuKind: 'lyric' | 'presentation' = 'lyric';
let missingScene = false;
const slideActions = {
  slides, currentSlideIndex: 0, setCurrentSlideIndex: calls.select,
  duplicateSlide: calls.duplicate, deleteSlide: calls.remove, moveSlide: calls.move,
  reorderSlide: calls.reorder, setLyricBlankSlides: calls.blanks,
};

vi.mock('@renderer/components/layout/sortable-list', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../apps/cast/renderer/components/layout/sortable-list')>();
  return {
    ...original,
    SortableList: {
      ...original.SortableList,
      Root: (props: SortableListRootProps) => {
        drag = props;
        return <>{props.children}{props.dragOverlay}</>;
      },
    },
    useSortableItem: () => ({
      containerRef: () => {}, containerStyle: {}, isDragging: false,
      handleProps: { role: 'button', tabIndex: 0, onKeyDown: calls.dragKey },
    }),
  };
});
vi.mock('@renderer/components/layout/virtualized-list', () => ({
  VirtualizedList: ({ children, scrollToIndexRef, ...props }: {
    children: ReactNode; role: string; 'aria-label': string; onKeyDown: React.KeyboardEventHandler;
    'data-shortcut-panel': string; tabIndex: number;
    scrollToIndexRef: React.MutableRefObject<((index: number) => void) | null>;
  }) => {
    useEffect(() => {
      scrollToIndexRef.current = calls.scroll;
      return () => { scrollToIndexRef.current = null; };
    }, [scrollToIndexRef]);
    return <div role={props.role} aria-label={props['aria-label']} onKeyDown={props.onKeyDown}
      data-shortcut-panel={props['data-shortcut-panel']} tabIndex={props.tabIndex}>{children}</div>;
  },
}));
vi.mock('@renderer/screens/item-editor/screen-context', () => ({ useItemEditorScreen: () => screenValue }));
vi.mock('@renderer/contexts/slide-context', () => ({ useSlides: () => slideActions }));
vi.mock('@renderer/contexts/navigation-context', () => ({ useNavigation: () => ({ currentItemRef: { type: menuKind, id: 'item' } }) }));
vi.mock('@renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ liveSlidesById: new Map(slides.map((slide) => [slide.id, slide])), slideTagsById: new Map([['blue', { colorKey: 'blue' }]]) }),
}));
vi.mock('@renderer/components/display/lazy-scene-stage', () => ({ LazySceneStage: () => <span>Preview</span> }));
vi.mock('@renderer/features/automation', () => ({ SlideAutomationMenu: () => null, SlideBindingsMenu: () => null }));
vi.mock('@renderer/features/items', async () => {
  const reorder = await import('../../../apps/cast/renderer/features/items/use-slide-reorder');
  const bulk = await import('../../../apps/cast/renderer/features/items/use-slide-bulk-actions');
  const selection = await import('../../../apps/cast/renderer/features/items/use-slide-list-selection');
  return { ...reorder, ...bulk, ...selection, SlideTagManagerProvider: ({ children }: { children: ReactNode }) => <>{children}</>, SlideTagMenu: () => null };
});

function ListHarness() {
  const [index, setIndex] = useState(0);
  screenValue = {
    state: {
      slides, currentSlideIndex: index, currentSlide: slides[index], browsedLiveSlideId: 'a',
      currentItemRef: { type: 'lyric', id: 'item' }, effectiveElements: index === 1 || index === 3 ? [] : [{}],
    },
    actions: {
      ...slideActions, setCurrentSlideIndex: (next: number) => { calls.select(next); setIndex(next); },
      getSlideElements: (id: string) => id === 'c' ? [{}] : [],
      getThumbnailScene: (id: string) => missingScene && id === 'b' ? null : scene,
    },
  };
  return <ItemEditorSlideList getScrollElement={() => null} />;
}

function Menu({ ids }: { ids: string[] }) {
  return <ConfirmProvider><ContextMenu.Root open position={{ x: 20, y: 20 }}>
    <ContextMenu.Portal><ContextMenu.Menu><SlideActionsMenu slideIds={ids} /></ContextMenu.Menu></ContextMenu.Portal>
  </ContextMenu.Root></ConfirmProvider>;
}
function tile(index: string) {
  return screen.getByText(index).closest('[role="button"]') as HTMLElement;
}
beforeEach(() => { vi.clearAllMocks(); menuKind = 'lyric'; missingScene = false; });
afterEach(cleanup);

describe('slide list and tiles', () => {
  it('moves focus and the actions selection together after clicking a sortable slide', async () => {
    render(<ConfirmProvider><ListHarness /></ConfirmProvider>);
    const first = tile('1');
    const second = tile('2');
    act(() => first.focus());
    fireEvent.click(first);
    expect(fireEvent.keyDown(first, { key: 'ArrowDown' })).toBe(false);
    expect(calls.select).toHaveBeenLastCalledWith(1);
    expect(document.activeElement).toBe(second);
    await act(async () => { expect(await runFocusedMenuCommand(second, 'edit.duplicate')).toBe(true); });
    expect(calls.duplicate.mock.calls).toEqual([['b']]);
    fireEvent.keyDown(second, { key: 'ArrowUp' });
    expect(calls.select).toHaveBeenLastCalledWith(0);
    expect(document.activeElement).toBe(first);
    expect(fireEvent.keyDown(first, { key: 'ArrowUp' })).toBe(true);
    expect(fireEvent.keyDown(tile('4'), { key: 'ArrowDown' })).toBe(true);
  });

  it('keeps the grid focused for continued navigation when the next thumbnail is absent', () => {
    missingScene = true;
    render(<ConfirmProvider><ListHarness /></ConfirmProvider>);
    const grid = screen.getByRole('grid', { name: 'Current lyrics' });
    act(() => tile('1').focus());
    fireEvent.keyDown(tile('1'), { key: 'ArrowDown' });
    expect(calls.select).toHaveBeenLastCalledWith(1);
    expect(document.activeElement).toBe(grid);
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    expect(calls.select).toHaveBeenLastCalledWith(2);
    expect(document.activeElement).toBe(tile('3'));
  });

  it('routes native Edit commands to the visible editor slide selection', async () => {
    render(<ConfirmProvider><ListHarness /></ConfirmProvider>);
    const grid = screen.getByRole('grid', { name: 'Current lyrics' });
    await act(async () => { expect(await runFocusedMenuCommand(grid, 'edit.selectAll')).toBe(true); });
    await act(async () => { expect(await runFocusedMenuCommand(grid, 'edit.duplicate')).toBe(true); });
    expect(calls.duplicate.mock.calls).toEqual([['a'], ['b'], ['c']]);
    let deletion!: Promise<boolean>;
    act(() => { deletion = runFocusedMenuCommand(grid, 'edit.delete'); });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await act(async () => { expect(await deletion).toBe(true); });
    expect(calls.remove.mock.calls).toEqual([['c'], ['b'], ['a']]);
    await act(async () => { expect(await runFocusedMenuCommand(grid, 'edit.clearSelection')).toBe(true); });
  });

  it('browses and range-selects slides, displays previews and skips missing scenes', () => {
    missingScene = true;
    render(<ConfirmProvider><ListHarness /></ConfirmProvider>);
    expect(screen.getByRole('grid', { name: 'Current lyrics' })).toBeTruthy();
    expect(screen.queryByText('2')).toBeNull();
    expect(screen.getAllByText('Preview')).toHaveLength(3);
    fireEvent.click(tile('3'));
    expect(calls.select).toHaveBeenCalledWith(2);
    fireEvent.click(tile('1'), { shiftKey: true });
    expect(calls.select).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(tile('3'), { clientX: 20, clientY: 20 });
    expect(screen.getByRole('menuitem', { name: 'Duplicate 3 slides' })).toBeTruthy();
  });

  it('leaves drag gestures to the sensor and suspends slide commands until cancellation', async () => {
    render(<ConfirmProvider><ListHarness /></ConfirmProvider>);
    const row = tile('2');
    fireEvent.click(row);
    act(() => drag.onDragStart({ active: { id: 'b' } } as DragStartEvent));
    expect(fireEvent.keyDown(row, { key: 'ArrowDown' })).toBe(true);
    expect(fireEvent.keyDown(row, { key: 'Escape' })).toBe(true);
    for (const key of ['a', 'd']) fireEvent.keyDown(row, { key, ctrlKey: true });
    for (const key of ['Delete', 'Backspace', 'Enter']) fireEvent.keyDown(row, { key });
    fireEvent.keyDown(row, { key: ' ', shiftKey: true });
    expect(calls.select).toHaveBeenCalledTimes(1);
    expect(calls.duplicate).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(await runFocusedMenuCommand(row, 'edit.duplicate')).toBe(false);
    act(() => drag.onDragCancel());
    fireEvent.keyDown(row, { key: 'd', ctrlKey: true });
    expect(calls.duplicate.mock.calls).toEqual([['b']]);
  });

  it('honors the drag marker while the sensor owns the keyboard', () => {
    render(<ConfirmProvider><ListHarness /></ConfirmProvider>);
    const row = tile('1');
    row.dataset.sortableDragging = '';
    for (const key of ['a', 'd']) expect(fireEvent.keyDown(row, { key, ctrlKey: true })).toBe(true);
    for (const key of ['ArrowDown', 'Delete', 'Backspace', 'Escape']) expect(fireEvent.keyDown(row, { key })).toBe(true);
    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.duplicate).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('does not resolve optimistic row positions against stale slide indexes while saving a reorder', async () => {
    let finish!: () => void;
    calls.reorder.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<ConfirmProvider><ListHarness /></ConfirmProvider>);
    const first = tile('1');
    act(() => first.focus());
    act(() => drag.onDragStart({ active: { id: 'b' } } as DragStartEvent));
    act(() => drag.onDragEnd({ active: { id: 'b' }, over: { id: 'c' } } as DragEndEvent));
    expect(drag.ids).toEqual(['a', 'c', 'b', 'blank']);
    expect(drag.activeId).toBeNull();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    fireEvent.keyDown(tile('2'), { key: 'Enter' });
    expect(calls.select).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
    await act(async () => { finish(); });
    expect(drag.disabled).toBe(false);
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(calls.select).toHaveBeenLastCalledWith(1);
    expect(document.activeElement).toBe(tile('2'));
  });

  it('previews a keyboard drag and persists its new order with the active slide', async () => {
    render(<ConfirmProvider><ListHarness /></ConfirmProvider>);
    fireEvent.click(tile('2'));
    expect(calls.select).toHaveBeenCalledWith(1);
    act(() => drag.onDragStart({ active: { id: 'b' } } as DragStartEvent));
    expect(drag.activeId).toBe('b');
    expect(drag.dragOverlay).toBeTruthy();
    expect(screen.getAllByText('Preview')).toHaveLength(5);
    drag.virtualizedKeyboard?.scrollToIndex(2);
    expect(calls.scroll).toHaveBeenCalledWith(2);
    act(() => drag.virtualizedKeyboard?.onMoveToIndex(2));
    await act(async () => { drag.onDragEnd({ active: { id: 'b' }, over: { id: 'c' } } as DragEndEvent); });
    await waitFor(() => expect(calls.reorder).toHaveBeenCalledWith('b', 2));
    expect(calls.select).toHaveBeenLastCalledWith(2);
  });

  it('cancels a drag without a scene and previews a nonactive slide', () => {
    missingScene = true;
    render(<ConfirmProvider><ListHarness /></ConfirmProvider>);
    act(() => drag.onDragStart({ active: { id: 'b' } } as DragStartEvent));
    expect(drag.activeId).toBe('b');
    expect(drag.dragOverlay).toBeNull();
    act(() => drag.onDragCancel());
    act(() => drag.onDragStart({ active: { id: 'c' } } as DragStartEvent));
    expect(drag.activeId).toBe('c');
    expect(drag.dragOverlay).toBeTruthy();
    act(() => drag.onDragCancel());
    expect(drag.activeId).toBeNull();
    expect(calls.reorder).not.toHaveBeenCalled();
  });

  it('renders an inert overlay tile and ignores modifier double clicks', () => {
    const onSelect = vi.fn();
    const props = { slideId: 'a', scene, index: 0, isActive: true, isSelected: true, isLive: true, isEmpty: false, actionSlideIds: ['a'], onSelect };
    const view = render(<SlideTile {...props} overlay />);
    expect(screen.queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByText('1'));
    expect(onSelect).not.toHaveBeenCalled();
    view.rerender(<SlideTile {...props} />);
    fireEvent.doubleClick(tile('1'), { ctrlKey: true });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.doubleClick(tile('1'));
    expect(onSelect).toHaveBeenCalledWith(false);
  });

  it('updates a tile object ref and reflects drag styling', () => {
    const ref = createRef<HTMLDivElement>();
    const view = render(<SlideTileBody slideId="a" scene={scene} index={0} isActive isSelected isLive
      isEmpty={false} actionSlideIds={['a']} onSelect={vi.fn()} containerRef={ref} dragging overlay />);
    expect(ref.current?.className).toContain('cursor-grabbing');
    view.unmount();
    expect(ref.current).toBeNull();
  });
});

describe('slide actions', () => {
  it('moves a single slide and disables moves at the ends', async () => {
    const view = render(<Menu ids={['a']} />);
    expect(screen.getByRole('menuitem', { name: 'Move up' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }));
    expect(calls.move).toHaveBeenCalledWith('a', 'down');
    view.unmount();
    render(<Menu ids={['c']} />);
    expect(screen.getByRole('menuitem', { name: 'Move down' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
    expect(calls.move).toHaveBeenCalledWith('c', 'up');
  });

  it('moves a block while retaining runtime blanks and confirms bulk deletion', async () => {
    render(<Menu ids={['b', 'c']} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move 2 slides up' }));
    await waitFor(() => expect(calls.reorder).toHaveBeenCalledWith('b', 0));
    expect(calls.reorder).toHaveBeenCalledWith('c', 1);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete 2 slides' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(calls.remove).not.toHaveBeenCalled();
  });

  it('offers only blank-slide settings for a runtime blank', async () => {
    render(<Menu ids={['blank']} />);
    expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Blank slides' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Beginning and end' }));
    expect(calls.blanks).toHaveBeenCalledWith('both');
  });

  it.each([
    ['None', 'none'], ['At beginning', 'start'], ['At end', 'end'],
  ] as const)('sets lyric blank slides to %s', async (label, value) => {
    render(<Menu ids={['b']} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Blank slides' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: label }));
    expect(calls.blanks).toHaveBeenCalledWith(value);
  });

  it('moves a block down and duplicates its authored slides', async () => {
    const view = render(<Menu ids={['a', 'b']} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move 2 slides down' }));
    await waitFor(() => expect(calls.reorder).toHaveBeenCalledWith('a', 1));
    expect(calls.reorder).toHaveBeenCalledWith('b', 2);
    view.unmount();
    render(<Menu ids={['a', 'b']} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate 2 slides' }));
    await waitFor(() => expect(calls.duplicate).toHaveBeenCalledTimes(2));
    expect(calls.duplicate).toHaveBeenCalledWith('a');
    expect(calls.duplicate).toHaveBeenCalledWith('b');
  });

  it('confirms deletion and handles a move that fails', async () => {
    menuKind = 'presentation';
    const view = render(<Menu ids={['b']} />);
    calls.move.mockRejectedValueOnce(new Error('Slide removed'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
    await act(async () => {});
    view.unmount();
    render(<Menu ids={['b']} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(calls.remove).toHaveBeenCalledWith('b'));
  });

  it('handles rejected move, duplicate and deletion actions', async () => {
    menuKind = 'presentation';
    const view = render(<Menu ids={['b']} />);
    calls.move.mockRejectedValueOnce(new Error('Slide removed'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }));
    await act(async () => {});
    view.unmount();

    const block = render(<Menu ids={['b', 'c']} />);
    calls.reorder.mockRejectedValueOnce(new Error('Slide removed'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move 2 slides up' }));
    await act(async () => {});
    block.unmount();

    const down = render(<Menu ids={['a', 'b']} />);
    calls.reorder.mockRejectedValueOnce(new Error('Slide removed'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move 2 slides down' }));
    await act(async () => {});
    down.unmount();

    const duplicate = render(<Menu ids={['b']} />);
    calls.duplicate.mockRejectedValueOnce(new Error('Slide removed'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
    await act(async () => {});
    duplicate.unmount();

    render(<Menu ids={['b']} />);
    calls.remove.mockRejectedValueOnce(new Error('Slide removed'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await act(async () => {});
    expect(calls.remove).toHaveBeenCalledWith('b');
  });
});

it('supports keyboard selection, drag activation and layer-name cancellation', () => {
  const element: SlideElement = {
    id: 'shape', slideId: 'a', type: 'shape', x: 0, y: 0, width: 10, height: 10,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
    payload: { fillColor: '#fff', borderColor: '#000', borderWidth: 1, borderRadius: 0, name: 'A custom layer' },
  };
  render(<SortableLayerRow element={element} isSelected={false} onSelect={calls.select} onRename={calls.rename}
    onToggleVisibility={calls.visibility} onToggleLock={calls.lock} />);
  const row = screen.getByRole('button', { name: 'A custom layer' });
  fireEvent.keyDown(row, { key: ' ', shiftKey: true });
  expect(calls.select).toHaveBeenCalled();
  fireEvent.keyDown(row, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(row, { key: 'Enter', metaKey: true, ctrlKey: true });
  expect(calls.select).toHaveBeenCalledOnce();
  fireEvent.keyDown(row, { key: ' ' });
  expect(calls.dragKey).toHaveBeenCalled();
  fireEvent.keyDown(row, { key: 'Enter' });
  expect(calls.select).toHaveBeenCalledTimes(2);
  fireEvent.doubleClick(screen.getByText('A custom layer'));
  const input = screen.getByRole('textbox', { name: 'Layer name' });
  fireEvent.change(input, { target: { value: 'Discard' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(calls.rename).not.toHaveBeenCalled();
  fireEvent.doubleClick(screen.getByText('A custom layer'));
  const next = screen.getByRole('textbox', { name: 'Layer name' });
  fireEvent.change(next, { target: { value: 'Saved' } });
  fireEvent.click(next);
  expect(calls.select).toHaveBeenCalledTimes(2);
  fireEvent.blur(next);
  expect(calls.rename).toHaveBeenCalledWith('shape', 'Saved');
});

it('shows and unlocks hidden layers without selecting them', () => {
  const element: SlideElement = {
    id: 'text', slideId: 'a', type: 'text', x: 0, y: 0, width: 10, height: 10,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
    payload: { text: '', fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left', locked: true, visible: false },
  };
  const props = { element, isSelected: false, onSelect: calls.select, onRename: calls.rename,
    onToggleVisibility: calls.visibility, onToggleLock: calls.lock };
  const view = render(<SortableLayerRow {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Unlock layer' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show layer' }));
  expect(calls.lock).toHaveBeenCalledWith('text', false);
  expect(calls.visibility).toHaveBeenCalledWith('text', true);
  expect(calls.select).not.toHaveBeenCalled();
  fireEvent.doubleClick(screen.getByText('Text'));
  const input = screen.getByRole('textbox', { name: 'Layer name' });
  expect(input.getAttribute('placeholder')).toBe('Text');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(calls.rename).not.toHaveBeenCalled();
  view.rerender(<SortableLayerRow {...props} element={{ ...element, payload: { ...element.payload, text: 'A long line of text that should be shortened' } }} />);
  expect(screen.getByText('A long line of text that should…')).toBeTruthy();
});
