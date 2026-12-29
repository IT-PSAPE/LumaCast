// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContextMenu } from '@lumacast/ui';
import { SlideBrowserContent } from '../../../apps/cast/renderer/features/items/slide-browser-content';
import { useDeckBrowserView } from '../../../apps/cast/renderer/features/items/use-deck-browser-view';
import { useSlideNotesPanel } from '../../../apps/cast/renderer/features/items/use-slide-notes-panel';
import { act, renderHook } from '@testing-library/react';
import { runFocusedMenuCommand } from '@renderer/utils/focused-menu-actions';

const state = vi.hoisted(() => ({
  slides: [{ id: 'blank', runtimeBlank: 'start' }, { id: 'a', notes: 'Opening', tagId: 'tag' }, { id: 'b' }, { id: 'c' }] as {
    id: string; runtimeBlank?: string; notes?: string; tagId?: string;
  }[],
  index: 1,
  live: 'b' as string | null,
  item: { type: 'lyric', id: 'song' } as { type: string; id: string } | null,
  currentItem: { id: 'song' } as { id: string } | null,
  mode: 'grid',
  workbench: 'show',
  detached: false,
  rows: [{ id: 'entry', kind: 'item', reference: { type: 'lyric', itemId: 'song' } }],
  activate: vi.fn(), focus: vi.fn(), reorder: vi.fn(async () => {}),
  duplicate: vi.fn(async () => {}), remove: vi.fn(async () => {}), confirm: vi.fn(async () => true),
  notes: vi.fn(async () => {}), action: vi.fn(), setMode: vi.fn(), selectEntry: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({
    currentItemRef: state.item, currentItem: state.currentItem, isDetachedDeckBrowser: state.detached,
    currentPlaylistRows: state.rows, currentPlaylistEntryId: 'entry',
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    slides: state.slides, currentSlideIndex: state.index, browsedLiveSlideId: state.live,
    slideElementsById: new Map([['a', [{ id: 'text' }]], ['b', [{ id: 'text' }]]]),
    activateSlide: state.activate, setCurrentSlideIndex: state.focus, reorderSlide: state.reorder,
    duplicateSlide: state.duplicate, deleteSlide: state.remove, selectPlaylistEntry: state.selectEntry,
    currentSlide: state.slides[state.index] ?? null, updateCurrentSlideNotes: state.notes,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({
    slides: state.slides, liveSlidesById: new Map(state.slides.map((slide) => [slide.id, slide])), slideTagsById: new Map([['tag', { colorKey: 'blue' }]]),
    resolveItemRef: () => state.currentItem && { ...state.currentItem, title: 'Song' },
    slidesForItemRef: () => state.slides,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({
    state: { workbenchMode: state.workbench, slideBrowserMode: state.mode, deckBrowserGridItemSize: 2,
      deckBrowserGridSizeMin: 1, deckBrowserGridSizeMax: 6, deckBrowserGridSizeStep: 1 },
    actions: { setSlideBrowserMode: state.setMode, setDeckBrowserGridItemSize: state.setMode },
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useThumbnailScene: () => (id: string) => ({ id, width: 1920, height: 1080 }),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ mutatePatch: vi.fn(), setStatusText: vi.fn() }),
}));
vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(), useConfirm: () => state.confirm,
}));
vi.mock('../../../apps/cast/renderer/components/display/lazy-scene-stage', () => ({
  LazySceneStage: ({ scene }: { scene: { id: string } }) => <span data-testid={`scene-${scene.id}`} />,
}));
vi.mock('../../../apps/cast/renderer/components/display/scene-frame', () => ({
  SceneFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../apps/cast/renderer/components/layout/thumbnail-grid', () => ({
  VirtualizedThumbnailGrid: ({ children }: { children: React.ReactNode }) => <div role="grid" aria-label="Slides">{children}</div>,
}));
vi.mock('../../../apps/cast/renderer/components/layout/virtualized-list', () => ({
  VirtualizedList: ({ children }: { children: React.ReactNode }) => <div role="list" aria-label="Slide outline">{children}</div>,
}));
vi.mock('../../../apps/cast/renderer/components/layout/sortable-list', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../apps/cast/renderer/components/layout/sortable-list')>();
  return {
    ...actual,
    useSortableItem: () => ({ containerRef: undefined, containerStyle: undefined, isDragging: false, handleProps: {} }),
    SortableList: { Root: ({ children, dragOverlay, activeId, onDragStart, onDragEnd, onDragCancel }: {
      children: React.ReactNode; dragOverlay?: React.ReactNode; activeId: string | null;
      onDragStart: (event: object) => void; onDragEnd: (event: object) => void; onDragCancel: () => void;
    }) => <div>{children}
      <button onClick={() => onDragStart({ active: { id: 'a' } })}>Lift slide</button>
      {activeId && <button onClick={() => onDragEnd({ active: { id: activeId }, over: { id: 'c' } })}>Drop slide</button>}
      {activeId && <button onClick={onDragCancel}>Cancel drag</button>}
      {activeId && dragOverlay}
    </div> },
  };
});
const integrations = {
  renderBindingsBadge: (id: string) => <span>Binding {id}</span>,
  renderActionsMenu: (ids: string[]) => <ContextMenu.Item onSelect={() => state.action(ids)}>Slide actions</ContextMenu.Item>,
};

beforeEach(() => {
  vi.clearAllMocks();
  state.index = 1;
  state.live = 'b';
  state.item = { type: 'lyric', id: 'song' };
  state.currentItem = { id: 'song' };
  state.mode = 'grid';
  state.workbench = 'show';
  state.detached = false;
  state.slides = [{ id: 'blank', runtimeBlank: 'start' }, { id: 'a', notes: 'Opening', tagId: 'tag' }, { id: 'b' }, { id: 'c' }];
  state.confirm.mockResolvedValue(true);
});
afterEach(cleanup);

it('switches browser variants and playlist tabs according to the active workbench', () => {
  const { result, rerender } = renderHook(useDeckBrowserView);
  expect(result.current.contentVariant).toBe('single-grid');
  expect(result.current.showPlaylistTabs).toBe(true);
  state.detached = true;
  state.mode = 'list';
  rerender();
  expect(result.current.contentVariant).toBe('single-list');
  expect(result.current.showPlaylistTabs).toBe(false);
  state.currentItem = null;
  rerender();
  expect(result.current.contentVariant).toBe('empty');
});

it('activates slides, supports range selection and keeps generated blanks out of bulk deletion', async () => {
  render(<SlideBrowserContent variant="single-grid" integrations={integrations} />);
  expect(screen.getAllByText('Auto-generated')).toHaveLength(1);
  const slide = (number: number) => screen.getByText(String(number)).closest('[role="button"]')!;
  fireEvent.click(slide(3));
  expect(state.activate).toHaveBeenCalledWith(2);
  fireEvent.click(slide(4), { shiftKey: true });
  expect(state.activate).toHaveBeenCalledTimes(1);
  fireEvent.doubleClick(slide(4));
  expect(state.focus).toHaveBeenCalledWith(3);
  fireEvent.keyDown(screen.getByRole('grid', { name: 'Slides' }), { key: 'a', ctrlKey: true });
  state.confirm.mockResolvedValueOnce(false);
  fireEvent.keyDown(screen.getByRole('grid', { name: 'Slides' }), { key: 'Delete' });
  await waitFor(() => expect(state.confirm).toHaveBeenCalled());
  expect(state.remove).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('grid', { name: 'Slides' }), { key: 'Backspace' });
  await waitFor(() => expect(state.remove).toHaveBeenCalledTimes(3));
  expect(state.remove.mock.calls).toEqual([['c'], ['b'], ['a']]);
  fireEvent.keyDown(screen.getByRole('grid', { name: 'Slides' }), { key: 'd', metaKey: true });
  fireEvent.keyDown(screen.getByRole('grid', { name: 'Slides' }), { key: 'd', metaKey: true, ctrlKey: true });
  expect(state.duplicate).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('grid', { name: 'Slides' }), { key: 'd', ctrlKey: true });
  await waitFor(() => expect(state.duplicate).toHaveBeenCalledTimes(3));
  expect(state.duplicate.mock.calls).toEqual([['a'], ['b'], ['c']]);
}, 30000);

it.each(['single-grid', 'single-list'] as const)('routes native Edit commands to the focused %s selection', async (variant) => {
  render(<SlideBrowserContent variant={variant} integrations={integrations} />);
  const target = screen.getByRole(variant === 'single-grid' ? 'grid' : 'list', {
    name: variant === 'single-grid' ? 'Slides' : 'Slide outline',
  });
  await act(async () => { expect(await runFocusedMenuCommand(target, 'edit.selectAll')).toBe(true); });
  await act(async () => { expect(await runFocusedMenuCommand(target, 'edit.duplicate')).toBe(true); });
  expect(state.duplicate.mock.calls).toEqual([['a'], ['b'], ['c']]);
  await act(async () => { expect(await runFocusedMenuCommand(target, 'edit.delete')).toBe(true); });
  expect(state.remove.mock.calls).toEqual([['c'], ['b'], ['a']]);
  await act(async () => { expect(await runFocusedMenuCommand(target, 'edit.clearSelection')).toBe(true); });
});

it('keeps slide menu actions out of slide browser toolbar controls', async () => {
  render(<section data-shortcut-panel="slide-browser" tabIndex={-1} aria-label="Slide browser">
    <button type="button">Toolbar action</button>
    <SlideBrowserContent variant="single-grid" integrations={integrations} />
  </section>);
  const section = screen.getByRole('region', { name: 'Slide browser' });
  const toolbar = screen.getByRole('button', { name: 'Toolbar action' });
  expect(await runFocusedMenuCommand(toolbar, 'edit.duplicate')).toBe(false);
  await act(async () => { expect(await runFocusedMenuCommand(section, 'edit.duplicate')).toBe(true); });
  expect(state.duplicate).toHaveBeenCalledWith('a');
});

it('opens a slide menu without activating it and persists a grid drag', async () => {
  render(<SlideBrowserContent variant="single-grid" integrations={integrations} />);
  fireEvent.contextMenu(screen.getByText('3').closest('[role="button"]')!, { clientX: 15, clientY: 20 });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Slide actions' }));
  expect(state.action).toHaveBeenCalledWith(['b']);
  expect(state.activate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Lift slide'));
  expect(screen.getAllByTestId('scene-a').length).toBe(2);
  fireEvent.click(screen.getByText('Drop slide'));
  await waitFor(() => expect(state.reorder).toHaveBeenCalledWith('a', 3));
  expect(state.focus).toHaveBeenCalledWith(3);
}, 30000);

it.each(['single-grid', 'single-list'] as const)('selects a focused %s slide without taking it live', (variant) => {
  render(<SlideBrowserContent variant={variant} integrations={integrations} />);
  const slide = screen.getByText('3').closest('[role="button"]')!;
  fireEvent.keyDown(slide, { key: 'Enter', ctrlKey: true });
  fireEvent.keyDown(slide, { key: 'Enter', repeat: true });
  fireEvent.keyDown(slide, { key: ' ', ctrlKey: true });
  expect(state.focus).not.toHaveBeenCalled();
  expect(state.activate).not.toHaveBeenCalled();
  fireEvent.keyDown(slide, { key: 'Enter' });
  expect(state.focus).toHaveBeenCalledWith(2);
  fireEvent.keyDown(slide, { key: ' ', shiftKey: true });
  expect(state.focus).toHaveBeenCalledTimes(1);
  expect(state.activate).not.toHaveBeenCalled();
});

it('selects and opens outline rows and handles an empty outline', async () => {
  const view = render(<SlideBrowserContent variant="single-list" integrations={integrations} />);
  const row = screen.getByText('2').closest('[role="button"]')!;
  fireEvent.click(row);
  expect(state.activate).toHaveBeenCalledWith(1);
  fireEvent.doubleClick(row);
  expect(state.focus).toHaveBeenCalledWith(1);
  fireEvent.click(screen.getByText('4').closest('[role="button"]')!, { ctrlKey: true });
  expect(state.activate).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Lift slide'));
  fireEvent.click(screen.getByText('Cancel drag'));
  expect(state.reorder).not.toHaveBeenCalled();
  state.slides = [];
  view.rerender(<SlideBrowserContent variant="single-list" integrations={integrations} />);
  expect(screen.getByText('No slides available.')).toBeTruthy();
}, 30000);

it('drafts notes per slide, resets drafts and disables editing in overlay mode', () => {
  const { result, rerender } = renderHook(useSlideNotesPanel);
  expect(result.current.notesDraft).toBe('Opening');
  act(() => result.current.handleNotesChange('New note'));
  expect(result.current.isDirty).toBe(true);
  act(() => result.current.handleSaveNotes());
  expect(state.notes).toHaveBeenCalledWith('New note');
  act(() => result.current.handleResetNotes());
  expect(result.current.notesDraft).toBe('Opening');
  state.index = 2;
  state.workbench = 'overlay-editor';
  rerender();
  expect(result.current.notesDraft).toBe('');
  expect(result.current.canEdit).toBe(false);
  expect(result.current.placeholder).toContain('unavailable');
  act(() => result.current.handleNotesChange('Forbidden'));
  act(() => result.current.handleSaveNotes());
  expect(state.notes).toHaveBeenCalledTimes(1);
});
