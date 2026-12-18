// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@lumacast/ui';
import { SplitPanel } from '../../../apps/cast/renderer/components/layout/panel-split/split-panel';
import { ItemEditorScreen } from '../../../apps/cast/renderer/screens/item-editor/page';

const calls = {
  browse: vi.fn(), createItem: vi.fn(), createSlide: vi.fn(async () => {}), renameItem: vi.fn(async () => {}),
  push: vi.fn(async () => {}), commit: vi.fn(), changeNotes: vi.fn(), saveNotes: vi.fn(), status: vi.fn(),
};
const presentation = { id: 'p', title: 'Morning', themeId: null };
let selected = true;
let pending = false;
const empty: never[] = [];
vi.mock('@renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({
    currentItem: selected ? presentation : null, currentItemRef: selected ? { type: 'presentation', id: 'p' } : null,
    browseItem: calls.browse, renameItem: calls.renameItem,
  }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({
    presentations: [presentation], lyrics: [], mediaAssets: [],
    presentationThemes: [], lyricThemes: [], presentationThemesById: new Map(), lyricThemesById: new Map(),
  }),
}));
vi.mock('@renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    slides: empty, currentSlide: null, currentSlideIndex: 0, browsedLiveSlideId: null,
    setCurrentSlideIndex: vi.fn(), createSlide: calls.createSlide,
  }),
}));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({ selectedElement: null, selectedElementIds: [], effectiveElements: empty, importMedia: vi.fn() }),
  useRenderScenes: () => ({ commitProgramScene: calls.commit, getThumbnailScene: vi.fn() }),
}));
vi.mock('@renderer/contexts/asset-editor/asset-editor-context', () => ({
  useDeckEditor: () => ({ getSlideElements: vi.fn(), hasPendingChanges: pending, isPushingChanges: false, pushChanges: calls.push }),
  useThemeEditor: () => ({ applyThemeToTarget: vi.fn(), detachThemeFromItem: vi.fn() }),
}));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ setStatusText: calls.status }) }));
vi.mock('@renderer/features/workbench', () => ({ useEditorLeftPanelNav: vi.fn() }));
vi.mock('@renderer/features/canvas', () => ({ StagePanel: () => <div>Canvas</div> }));
vi.mock('@renderer/features/items', () => ({
  useCreateItem: () => ({ open: calls.createItem }),
  useSlideNotesPanel: () => ({ notesDraft: 'Notes', handleNotesChange: calls.changeNotes, handleSaveNotes: calls.saveNotes, placeholder: 'Notes' }),
  SlideTimingModal: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) => isOpen ? <button onClick={onClose}>Close timing</button> : null,
}));

beforeEach(() => { vi.clearAllMocks(); selected = true; pending = false; });
afterEach(cleanup);

it('creates slides and items, edits notes and saves pending changes', async () => {
  const view = render(<ConfirmProvider><SplitPanel><ItemEditorScreen /></SplitPanel></ConfirmProvider>);
  expect(screen.getByText('No slides yet')).toBeTruthy();
  expect(screen.getByText('No objects on this slide.')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'Slide notes' }), { target: { value: 'Changed' } });
  fireEvent.blur(screen.getByRole('textbox', { name: 'Slide notes' }));
  expect(calls.changeNotes).toHaveBeenCalledWith('Changed');
  expect(calls.saveNotes).toHaveBeenCalled();
  async function chooseMenu(name: string) {
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(await screen.findByRole('menuitem', { name }));
  }
  await chooseMenu('New slide');
  expect(calls.createSlide).toHaveBeenCalled();
  await chooseMenu('New lyric');
  expect(calls.createItem).toHaveBeenCalledWith('lyric');
  await chooseMenu('New presentation');
  expect(calls.createItem).toHaveBeenCalledWith('presentation');
  await chooseMenu('Slide timing');
  fireEvent.click(screen.getByRole('button', { name: 'Close timing' }));
  expect(screen.queryByRole('button', { name: 'Close timing' })).toBeNull();
  pending = true;
  view.rerender(<ConfirmProvider><SplitPanel><ItemEditorScreen /></SplitPanel></ConfirmProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(calls.commit).toHaveBeenCalledTimes(1));
  expect(calls.push).toHaveBeenCalledTimes(1);
}, 30000);

it('disables slide actions without a selected item', async () => {
  selected = false;
  render(<ConfirmProvider><SplitPanel><ItemEditorScreen /></SplitPanel></ConfirmProvider>);
  expect(screen.getAllByText('No item selected').length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect((await screen.findByRole('menuitem', { name: 'New slide' })).getAttribute('aria-disabled')).toBe('true');
  expect((screen.getByRole('menuitem', { name: 'Slide timing' })).getAttribute('aria-disabled')).toBe('true');
}, 30000);
