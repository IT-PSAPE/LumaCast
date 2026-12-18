// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@lumacast/ui';
import { ItemInspector } from '../../../apps/cast/renderer/features/inspector/item-inspector';
import { SlideInspector } from '../../../apps/cast/renderer/features/inspector/slide-inspector';
import { SlideBackgroundInspector } from '../../../apps/cast/renderer/features/inspector/slide-background-inspector';
import { StageInspector } from '../../../apps/cast/renderer/features/inspector/stage-inspector';
import { ThemeInspector } from '../../../apps/cast/renderer/features/inspector/theme-inspector';

const calls = {
  renameItem: vi.fn(async () => {}), applyThemeToTarget: vi.fn(async () => {}),
  detachThemeFromItem: vi.fn(async () => {}), renameTheme: vi.fn(), updateThemeDraft: vi.fn(),
  updateStageDraft: vi.fn(), updateOverlayDraft: vi.fn(), updateCurrentSlideBackground: vi.fn(),
  setStatusText: vi.fn(),
};
const theme = { id: 'theme', name: 'Sunday' };
let item: { title: string; themeId: string | null } | null;
let itemRef: { type: 'presentation' | 'lyric'; id: string } | null;
let themes: typeof theme[];
let lyricThemes: typeof theme[];
let stage: { id: string; name: string } | null;
let currentTheme: typeof theme | null;
let overlay: { id: string; name: string; animation: { kind: string; durationMs: number; autoClearDurationMs: number | null } } | null;
let mode: string;
let slide: { background: null } | null;
let focusRequest: number | null;

vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => calls }));
vi.mock('@renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentItem: item, currentItemRef: itemRef, renameItem: calls.renameItem }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({
    presentationThemes: themes, lyricThemes,
    presentationThemesById: new Map(themes.map((entry) => [entry.id, entry])),
    lyricThemesById: new Map(lyricThemes.map((entry) => [entry.id, entry])), mediaAssets: [],
  }),
}));
vi.mock('@renderer/contexts/asset-editor/asset-editor-context', () => ({
  useThemeEditor: () => ({ ...calls, currentTheme, nameFocusRequest: focusRequest }),
  useStageEditor: () => ({ ...calls, currentStage: stage, nameFocusRequest: focusRequest }),
  useOverlayEditor: () => ({ ...calls, currentOverlay: overlay, nameFocusRequest: focusRequest }),
}));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: { workbenchMode: mode } }) }));
vi.mock('@renderer/contexts/slide-context', () => ({
  useSlides: () => ({ currentSlide: slide, updateCurrentSlideBackground: calls.updateCurrentSlideBackground }),
}));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({ useElements: () => ({ importMedia: vi.fn() }) }));

async function choose(label: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' });
  const row = await screen.findByRole('option', { name: option });
  fireEvent.pointerDown(row);
  fireEvent.click(row);
}
beforeEach(() => {
  vi.clearAllMocks();
  item = { title: 'Morning', themeId: 'theme' };
  itemRef = { type: 'presentation', id: 'item' };
  themes = [theme]; lyricThemes = [];
  stage = { id: 'stage', name: 'Confidence' };
  currentTheme = theme;
  overlay = { id: 'overlay', name: 'Lower third', animation: { kind: 'fade', durationMs: 250, autoClearDurationMs: 1000 } };
  mode = 'overlay-editor'; slide = { background: null }; focusRequest = null;
});
afterEach(cleanup);

describe('item settings', () => {
  it('validates names and resets the assigned theme only after confirmation', async () => {
    render(<ConfirmProvider><ItemInspector /></ConfirmProvider>);
    const name = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: '  ' } });
    fireEvent.blur(name);
    expect(calls.renameItem).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: '  Evening  ' } });
    fireEvent.blur(name);
    expect(calls.renameItem).toHaveBeenCalledWith(itemRef, 'Evening');

    fireEvent.click(screen.getByRole('button', { name: 'Reset to theme' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(calls.applyThemeToTarget).not.toHaveBeenCalled();
    calls.applyThemeToTarget.mockRejectedValueOnce(new Error('Unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to theme' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(calls.setStatusText).toHaveBeenCalledWith('Failed to reset to theme: Unavailable'));
    expect(calls.applyThemeToTarget).toHaveBeenCalledWith('theme', { type: 'item', itemRef });
    calls.detachThemeFromItem.mockRejectedValueOnce('missing');
    fireEvent.click(screen.getByRole('button', { name: 'Remove theme' }));
    await waitFor(() => expect(calls.setStatusText).toHaveBeenCalledWith('Failed to detach theme: missing'));
  }, 15000);

  it('shows unavailable assignments and applies only compatible themes', async () => {
    item = { title: 'Morning', themeId: 'deleted' };
    const view = render(<ConfirmProvider><ItemInspector /></ConfirmProvider>);
    expect(screen.getByText('Assigned theme unavailable.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove theme' }));
    expect(calls.detachThemeFromItem).toHaveBeenCalledWith(itemRef);
    calls.applyThemeToTarget.mockRejectedValueOnce(new Error('Cannot apply'));
    await choose('Theme', 'Sunday');
    await waitFor(() => expect(calls.setStatusText).toHaveBeenCalledWith('Failed to apply theme: Cannot apply'));
    item = { title: 'Song', themeId: null };
    itemRef = { type: 'lyric', id: 'song' };
    view.rerender(<ConfirmProvider><ItemInspector /></ConfirmProvider>);
    expect(screen.getByText('No compatible themes available.')).toBeTruthy();
    lyricThemes = [{ id: 'lyric-theme', name: 'Lyrics' }];
    view.rerender(<ConfirmProvider><ItemInspector /></ConfirmProvider>);
    await choose('Theme', 'Lyrics');
    expect(calls.applyThemeToTarget).toHaveBeenLastCalledWith('lyric-theme', { type: 'item', itemRef });
    item = null; itemRef = null;
    view.rerender(<ConfirmProvider><ItemInspector /></ConfirmProvider>);
    expect(screen.getByText('No item selected.')).toBeTruthy();
  }, 15000);
});

describe('resource settings', () => {
  it.each(['stage', 'theme'] as const)('focuses and validates the %s name and changes its background', async (kind) => {
    focusRequest = 1;
    const Inspector = kind === 'stage' ? StageInspector : ThemeInspector;
    const view = render(<Inspector />);
    const name = screen.getByRole('textbox', { name: 'Name' });
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: '' } }); fireEvent.blur(name);
    expect(calls.renameTheme).not.toHaveBeenCalled();
    expect(calls.updateStageDraft).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: '  Renamed  ' } }); fireEvent.blur(name);
    if (kind === 'stage') expect(calls.updateStageDraft).toHaveBeenCalledWith({ id: 'stage', name: 'Renamed' });
    else expect(calls.renameTheme).toHaveBeenCalledWith('theme', 'Renamed');
    await choose('Type', 'Solid color');
    if (kind === 'stage') expect(calls.updateStageDraft).toHaveBeenCalledWith({ id: 'stage', background: { type: 'color', color: '#000000FF' } });
    else expect(calls.updateThemeDraft).toHaveBeenCalledWith({ id: 'theme', background: { type: 'color', color: '#000000FF' } });
    if (kind === 'stage') stage = null; else currentTheme = null;
    view.rerender(<Inspector />);
    expect(screen.getByText(`No ${kind} selected.`)).toBeTruthy();
  });

  it('validates overlay transitions and clears optional auto-clear duration', async () => {
    focusRequest = 1;
    const view = render(<SlideInspector />);
    const name = screen.getByRole('textbox', { name: 'Name' });
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: '  Banner ' } }); fireEvent.blur(name);
    expect(calls.updateOverlayDraft).toHaveBeenCalledWith({ id: 'overlay', name: 'Banner' });
    await choose('Style', 'Pulse');
    expect(calls.updateOverlayDraft).toHaveBeenCalledWith({ id: 'overlay', animation: { kind: 'pulse', durationMs: 250, autoClearDurationMs: 1000 } });
    const duration = screen.getByRole('spinbutton', { name: 'Duration' });
    const autoClear = screen.getByRole('spinbutton', { name: 'Auto clear' });
    fireEvent.change(duration, { target: { value: '-15' } });
    fireEvent.change(autoClear, { target: { value: '' } }); fireEvent.blur(autoClear);
    expect(calls.updateOverlayDraft).toHaveBeenCalledWith({ id: 'overlay', animation: { kind: 'fade', durationMs: 0, autoClearDurationMs: null } });
    overlay = null;
    view.rerender(<SlideInspector />);
    expect(screen.getByText('No overlay selected.')).toBeTruthy();
    mode = 'item-editor';
    view.rerender(<SlideInspector />);
    expect(screen.queryByText('No overlay selected.')).toBeNull();
  }, 15000);

  it('updates a slide background and clears the panel when the slide is removed', async () => {
    const view = render(<SlideBackgroundInspector />);
    await choose('Type', 'Solid color');
    expect(calls.updateCurrentSlideBackground).toHaveBeenCalledWith({ type: 'color', color: '#000000FF' });
    slide = null;
    view.rerender(<SlideBackgroundInspector />);
    expect(screen.queryByRole('combobox', { name: 'Type' })).toBeNull();
  });
});
