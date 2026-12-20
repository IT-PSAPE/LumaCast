// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@lumacast/ui';
import { SplitPanel } from '../../../apps/cast/renderer/components/layout/panel-split/split-panel';
import { OverlayEditorScreen } from '../../../apps/cast/renderer/screens/overlay-editor/page';
import { StageEditorScreen } from '../../../apps/cast/renderer/screens/stage-editor/page';
import { ThemeEditorScreen } from '../../../apps/cast/renderer/screens/theme-editor/page';

const calls = {
  createOverlay: vi.fn(async () => {}), createStage: vi.fn(async () => {}), createTheme: vi.fn(),
  selectOverlay: vi.fn(), selectStage: vi.fn(), openThemeEditor: vi.fn(), requestNameFocus: vi.fn(),
  updateStageDraft: vi.fn(), updateOverlayDraft: vi.fn(), updateThemeDraft: vi.fn(), renameTheme: vi.fn(),
  pushChanges: vi.fn(async () => {}), commitProgramScene: vi.fn(), setStatusText: vi.fn(),
  reorder: vi.fn(async () => {}), duplicate: vi.fn(), remove: vi.fn(async () => {}),
};
const stage = { id: 'stage', name: 'Confidence', width: 1920, height: 1080, elements: [] };
const overlay = { id: 'overlay', name: 'Lower third', elements: [], animation: { kind: 'fade', durationMs: 250 } };
const theme = { id: 'theme', name: 'Sunday', width: 1920, height: 1080, elements: [] };
let empty = false;
let pending = false;
vi.mock('@renderer/contexts/asset-editor/asset-editor-context', () => ({
  useStageEditor: () => ({
    stages: empty ? [] : [stage], currentStageId: empty ? null : stage.id, currentStage: empty ? null : stage,
    setCurrentStageId: calls.selectStage, createStage: calls.createStage, pushChanges: calls.pushChanges,
    hasPendingChanges: pending, isPushingChanges: false, updateStageDraft: calls.updateStageDraft,
    reorderStage: calls.reorder, duplicateStage: calls.duplicate, deleteStage: calls.remove, requestNameFocus: calls.requestNameFocus,
  }),
  useOverlayEditor: () => ({
    overlays: empty ? [] : [overlay], currentOverlayId: empty ? null : overlay.id, currentOverlay: empty ? null : overlay,
    setCurrentOverlayId: calls.selectOverlay, createOverlay: calls.createOverlay, pushChanges: calls.pushChanges,
    hasPendingChanges: pending, isPushingChanges: false, updateOverlayDraft: calls.updateOverlayDraft,
    reorderOverlay: calls.reorder, duplicateOverlay: calls.duplicate, deleteOverlay: calls.remove, requestNameFocus: calls.requestNameFocus,
  }),
  useThemeEditor: () => ({
    themes: empty ? [] : [theme], themesByType: { presentation: empty ? [] : [theme], lyric: [] },
    themeType: 'presentation', currentThemeId: empty ? null : theme.id, currentTheme: empty ? null : theme,
    setThemeType: vi.fn(), openThemeEditor: calls.openThemeEditor, requestNameFocus: calls.requestNameFocus,
    createTheme: calls.createTheme, pushChanges: calls.pushChanges, hasPendingChanges: pending, isPushingChanges: false,
    reorderTheme: calls.reorder, duplicateTheme: calls.duplicate, deleteTheme: calls.remove,
    updateThemeDraft: calls.updateThemeDraft, renameTheme: calls.renameTheme,
  }),
}));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({ selectedElement: null, selectedElementIds: [], effectiveElements: [], importMedia: vi.fn() }),
  useRenderScenes: () => ({ commitProgramScene: calls.commitProgramScene }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({ mediaAssets: [] }) }));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => calls }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: { workbenchMode: 'overlay-editor' } }) }));
vi.mock('@renderer/features/canvas', () => ({ StagePanel: () => <div>Canvas</div> }));
vi.mock('@renderer/components/display/lazy-scene-stage', () => ({ LazySceneStage: () => <span>Preview</span> }));
vi.mock('@renderer/hooks/use-media-proxy-map', () => ({ useMediaProxyMap: () => new Map() }));

function Workspace({ children }: { children: React.ReactNode }) {
  return <ConfirmProvider><SplitPanel>{children}</SplitPanel></ConfirmProvider>;
}
async function menuItem(label: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: label }));
}
beforeEach(() => { vi.clearAllMocks(); empty = false; pending = false; });
afterEach(cleanup);

describe('resource editor screens', () => {
  it.each([
    ['stage', StageEditorScreen, 'Confidence', 'No stages yet', 'New stage'],
    ['overlay', OverlayEditorScreen, 'Lower third', 'No overlays yet', 'New overlay'],
  ] as const)('opens and creates a %s, then saves its pending edits', async (kind, Screen, name, emptyTitle, createLabel) => {
    const view = render(<Workspace><Screen /></Workspace>);
    expect(screen.getByText('Canvas')).toBeTruthy();
    fireEvent.click(screen.getByText(name));
    expect(kind === 'stage' ? calls.selectStage : calls.selectOverlay).toHaveBeenCalledWith(kind);
    fireEvent.doubleClick(screen.getByText(name));
    const title = screen.getByRole('textbox', { name: `Rename ${kind} ${name}` });
    fireEvent.change(title, { target: { value: 'Inline' } });
    fireEvent.blur(title);
    expect(kind === 'stage' ? calls.updateStageDraft : calls.updateOverlayDraft).toHaveBeenCalledWith({ id: kind, name: 'Inline' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: '  Renamed  ' } });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Name' }));
    expect(kind === 'stage' ? calls.updateStageDraft : calls.updateOverlayDraft).toHaveBeenCalledWith({ id: kind, name: 'Renamed' });
    pending = true;
    view.rerender(<Workspace><Screen /></Workspace>);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.commitProgramScene).toHaveBeenCalledTimes(1));
    empty = true;
    view.rerender(<Workspace><Screen /></Workspace>);
    expect(screen.getByText(emptyTitle)).toBeTruthy();
    await menuItem(createLabel);
    expect(kind === 'stage' ? calls.createStage : calls.createOverlay).toHaveBeenCalled();
  }, 30000);

  it('separates theme families and creates the empty family', async () => {
    render(<Workspace><ThemeEditorScreen /></Workspace>);
    expect(screen.getByText('Presentations')).toBeTruthy();
    expect(screen.getByText('Lyrics')).toBeTruthy();
    fireEvent.click(screen.getByText('Sunday'));
    expect(calls.openThemeEditor).toHaveBeenCalledWith('presentation', 'theme');
    fireEvent.doubleClick(screen.getByText('Sunday'));
    const title = screen.getByRole('textbox', { name: 'Rename theme Sunday' });
    fireEvent.change(title, { target: { value: 'Morning' } });
    fireEvent.keyDown(title, { key: 'Enter' });
    expect(calls.renameTheme).toHaveBeenCalledExactlyOnceWith('theme', 'Morning');
    fireEvent.click(screen.getByRole('button', { name: 'Create lyric theme' }));
    expect(calls.createTheme).toHaveBeenCalledWith('lyric');
    await menuItem('New presentation theme');
    expect(calls.createTheme).toHaveBeenCalledWith('presentation');
  }, 30000);
});
