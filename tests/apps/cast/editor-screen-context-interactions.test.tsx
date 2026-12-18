// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemEditorScreenProvider, useItemEditorScreen } from '../../../apps/cast/renderer/screens/item-editor/screen-context';
import { OverlayEditorScreenProvider, useOverlayEditorScreen } from '../../../apps/cast/renderer/screens/overlay-editor/screen-context';
import { StageEditorScreenProvider, useStageEditorScreen } from '../../../apps/cast/renderer/screens/stage-editor/screen-context';
import { ThemeEditorScreenProvider, useThemeEditorScreen } from '../../../apps/cast/renderer/screens/theme-editor/screen-context';
import { ItemPicker } from '../../../apps/cast/renderer/screens/item-editor/item-picker';

const api = {
  navigate: vi.fn(), commitProgramScene: vi.fn(), pushChanges: vi.fn(async () => {}),
  create: vi.fn(async () => null), select: vi.fn(), browseItem: vi.fn(), openCreate: vi.fn(),
  setCurrentSlideIndex: vi.fn(), getSlideElements: vi.fn(() => []), getThumbnailScene: vi.fn(() => null),
  openThemeEditor: vi.fn(), setThemeType: vi.fn(), requestNameFocus: vi.fn(),
};
let pending = false;
const presentations = [{ id: 'p', title: 'Morning worship' }];
const lyrics = [{ id: 'l', title: 'Amazing Grace' }];
const slides = [{ id: 's' }];
const overlays = [{ id: 'o' }];
const stages = [{ id: 'stage' }];
const themes = [{ id: 'theme' }];
vi.mock('@renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentItem: presentations[0], currentItemRef: { type: 'presentation', id: 'p' }, browseItem: api.browseItem }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({ presentations, lyrics }) }));
vi.mock('@renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    slides, currentSlide: slides[0], currentSlideIndex: 0, browsedLiveSlideId: null,
    setCurrentSlideIndex: api.setCurrentSlideIndex,
  }),
}));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({ effectiveElements: [] }),
  useRenderScenes: () => ({ commitProgramScene: api.commitProgramScene, getThumbnailScene: api.getThumbnailScene }),
}));
vi.mock('@renderer/contexts/asset-editor/asset-editor-context', () => ({
  useDeckEditor: () => ({ getSlideElements: api.getSlideElements, hasPendingChanges: pending, isPushingChanges: false, pushChanges: api.pushChanges }),
  useOverlayEditor: () => ({
    overlays, currentOverlayId: 'o', setCurrentOverlayId: api.select, createOverlay: api.create,
    hasPendingChanges: pending, isPushingChanges: false, pushChanges: api.pushChanges,
  }),
  useStageEditor: () => ({
    stages, currentStageId: 'stage', setCurrentStageId: api.select, createStage: api.create,
    hasPendingChanges: pending, isPushingChanges: false, pushChanges: api.pushChanges,
  }),
  useThemeEditor: () => ({
    themeType: 'presentation', setThemeType: api.setThemeType, themes,
    themesByType: { presentation: themes, lyric: [] }, currentThemeId: 'theme', currentTheme: themes[0],
    openThemeEditor: api.openThemeEditor, requestNameFocus: api.requestNameFocus, createTheme: api.create,
    hasPendingChanges: pending, isPushingChanges: false, pushChanges: api.pushChanges,
  }),
}));
vi.mock('@renderer/features/workbench', () => ({
  useEditorLeftPanelNav: (options: unknown) => api.navigate(options),
}));
vi.mock('@renderer/features/items', () => ({
  useCreateItem: () => ({ open: api.openCreate }), useSlideNotesPanel: () => ({ notesDraft: '' }),
}));

function ItemProbe() {
  const { state, actions } = useItemEditorScreen();
  return <><span>{state.pickerItems.length} items</span><button onClick={() => { void actions.saveChanges().catch(() => {}); }}>Save</button></>;
}
function OverlayProbe() {
  const { actions } = useOverlayEditorScreen();
  return <><button onClick={() => actions.selectOverlay('other')}>Select</button><button onClick={() => { void actions.saveChanges().catch(() => {}); }}>Save</button></>;
}
function StageProbe() {
  const { actions } = useStageEditorScreen();
  return <><button onClick={() => actions.selectStage('other')}>Select</button><button onClick={() => { void actions.saveChanges().catch(() => {}); }}>Save</button></>;
}
function ThemeProbe() {
  const { actions } = useThemeEditorScreen();
  return <><button onClick={() => actions.selectTheme('lyric', 'other')}>Select</button><button onClick={() => { void actions.saveChanges().catch(() => {}); }}>Save</button></>;
}

beforeEach(() => { vi.clearAllMocks(); pending = false; });
afterEach(cleanup);

describe('editor screen coordination', () => {
  it.each([
    ['item', ItemEditorScreenProvider, ItemProbe],
    ['overlay', OverlayEditorScreenProvider, OverlayProbe],
    ['stage', StageEditorScreenProvider, StageProbe],
    ['theme', ThemeEditorScreenProvider, ThemeProbe],
  ] as const)('saves %s changes before committing the program scene', async (kind, Provider, Probe) => {
    const view = render(<Provider><Probe /></Provider>);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(api.pushChanges).not.toHaveBeenCalled();
    pending = true;
    view.rerender(<Provider><Probe /></Provider>);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.commitProgramScene).toHaveBeenCalledTimes(1));
    expect(api.pushChanges).toHaveBeenCalledTimes(1);
    api.pushChanges.mockRejectedValueOnce(new Error('Write failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.pushChanges).toHaveBeenCalledTimes(2));
    expect(api.commitProgramScene).toHaveBeenCalledTimes(1);
    if (kind !== 'item') {
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
      if (kind === 'theme') expect(api.openThemeEditor).toHaveBeenCalledWith('lyric', 'other');
      else expect(api.select).toHaveBeenCalledWith('other');
    }
    expect(api.navigate).toHaveBeenCalled();
  });

  it('filters the item picker, navigates results and closes on selection or Escape', async () => {
    render(<ItemEditorScreenProvider><ItemPicker /><ItemProbe /></ItemEditorScreenProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Select item' }));
    const search = await screen.findByRole('combobox', { name: 'Search items' });
    fireEvent.change(search, { target: { value: 'grace' } });
    expect(screen.getByRole('option', { name: /Amazing Grace/ })).toBeTruthy();
    fireEvent.change(search, { target: { value: 'no match' } });
    expect(screen.getByText('No items match.')).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(api.browseItem).not.toHaveBeenCalled();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(api.browseItem).toHaveBeenCalledWith({ type: 'lyric', id: 'l' });
    fireEvent.click(screen.getByRole('button', { name: 'Select item' }));
    fireEvent.keyDown(await screen.findByRole('combobox', { name: 'Search items' }), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Select item' }).getAttribute('aria-expanded')).toBe('false');
  }, 20000);
});
