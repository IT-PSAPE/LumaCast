import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  setCurrentPlaylistId: vi.fn(),
  setWorkbenchMode: vi.fn(),
}));

vi.mock('../../../../../apps/cast/renderer/contexts/command-palette-context', () => ({ useCommandPalette: () => ({ isOpen: true, close: mocks.close }) }));
vi.mock('../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({
    snapshot: { playlists: [{ id: 'pl1', name: 'Sunday' }, { id: 'pl2', name: 'Midweek' }] },
  }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ setCurrentPlaylistId: mocks.setCurrentPlaylistId, browseItem: vi.fn() }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ actions: { setWorkbenchMode: mocks.setWorkbenchMode }, overlayStack: { rootElement: null, stack: [], baseZIndex: 100, register: () => undefined, unregister: () => undefined } }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ presentations: [], lyrics: [], mediaAssets: [], presentationThemes: [], lyricThemes: [] }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useAudio: () => ({ armAudio: vi.fn() }),
  usePresentationMediaLayer: () => ({ setMediaLayerAsset: vi.fn() }),
  useVideo: () => ({ setVideoLayerAsset: vi.fn() }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useOverlayEditor: () => ({ overlays: [], setCurrentOverlayId: vi.fn() }),
  useStageEditor: () => ({ stages: [], setCurrentStageId: vi.fn() }),
  useThemeEditor: () => ({ themesByType: { presentation: [], lyric: [] }, setCurrentThemeId: vi.fn() }),
}));
vi.mock('../../../../../apps/cast/renderer/features/automation', () => ({ useAutomation: () => ({ state: { automations: [] }, actions: { runAutomation: vi.fn() } }) }));

const { CommandPalette } = await import('../../../../../apps/cast/renderer/application/command-palette');

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('CommandPalette', () => {
  it('exposes a combobox whose active option follows the arrow keys', async () => {
    render(<CommandPalette />);
    const input = await screen.findByRole('combobox', { name: 'Search commands' });
    await waitFor(() => expect(document.activeElement).toBe(input));
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
    expect(options[1].getAttribute('aria-selected')).toBe('true');
  });

  it('keeps results out of the Tab order and Tab inside the search field', async () => {
    render(<CommandPalette />);
    const input = await screen.findByRole('combobox');
    for (const option of screen.getAllByRole('option')) expect(option.getAttribute('tabindex')).toBe('-1');
    const notPrevented = fireEvent.keyDown(input, { key: 'Tab' });
    expect(notPrevented).toBe(false);
  });

  it('runs the active result on Enter and closes', async () => {
    render(<CommandPalette />);
    const input = await screen.findByRole('combobox');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.setCurrentPlaylistId).toHaveBeenCalledWith('pl2');
    expect(mocks.setWorkbenchMode).toHaveBeenCalledWith('show');
    expect(mocks.close).toHaveBeenCalled();
  });

  it('filters by the query', async () => {
    render(<CommandPalette />);
    const input = await screen.findByRole('combobox');
    fireEvent.change(input, { target: { value: 'mid' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByText('Midweek')).toBeTruthy();
  });
});
