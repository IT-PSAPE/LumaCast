// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CommandPalette } from '@renderer/application/command-palette';
import { DeferredAppOverlays } from '@renderer/application/deferred-app-overlays';

const fixture = vi.hoisted(() => ({
  open: true,
  snapshot: null as null | { playlists: Array<{ id: string; name: string; icon: null }> },
  content: { presentations: [] as Array<{ id: string; title: string }>, lyrics: [] as Array<{ id: string; title: string }>,
    mediaAssets: [] as Array<{ id: string; name: string; type: string }>,
    presentationThemes: [] as Array<{ id: string; name: string }>, lyricThemes: [] as Array<{ id: string; name: string }> },
  overlay: { overlays: [] as Array<{ id: string; name: string }>, setCurrentOverlayId: vi.fn() },
  stage: { stages: [] as Array<{ id: string; name: string }>, setCurrentStageId: vi.fn() },
  theme: { openThemeEditor: vi.fn() },
  navigation: { setCurrentPlaylistId: vi.fn(), browseItem: vi.fn() },
  workbench: { setWorkbenchMode: vi.fn(), setDrawerTab: vi.fn() },
  setMediaLayerAsset: vi.fn(), armVideo: vi.fn(), armAudio: vi.fn(), setCurrentAutomationId: vi.fn(), runAutomation: vi.fn(),
  automations: [] as Array<{ id: string; name: string; description: string }>,
  close: vi.fn(),
}));
vi.mock('@renderer/contexts/command-palette-context', () => ({ useCommandPalette: () => ({ isOpen: fixture.open, close: fixture.close }) }));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ snapshot: fixture.snapshot }) }));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => fixture.content }));
vi.mock('@renderer/contexts/navigation-context', () => ({ useNavigation: () => fixture.navigation }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ actions: fixture.workbench }) }));
vi.mock('@renderer/contexts/asset-editor/asset-editor-context', () => ({
  useOverlayEditor: () => fixture.overlay, useStageEditor: () => fixture.stage, useThemeEditor: () => fixture.theme,
}));
vi.mock('@renderer/contexts/playback/playback-context', () => ({
  usePresentationMediaLayer: () => ({ setMediaLayerAsset: fixture.setMediaLayerAsset }),
  useVideo: () => ({ armVideo: fixture.armVideo }), useAudio: () => ({ armAudio: fixture.armAudio }),
}));
vi.mock('@renderer/features/automation', () => ({ useAutomation: () => ({
  state: { automations: fixture.automations }, actions: { setCurrentAutomationId: fixture.setCurrentAutomationId, runAutomation: fixture.runAutomation },
}) }));
vi.mock('@renderer/features/agent', () => ({ AgentChatPopupGate: () => null }));
vi.mock('@renderer/features/session', () => ({ SessionNotices: () => null }));
vi.mock('@renderer/components/display/entity-icon', () => ({
  ItemIcon: () => <span />, MediaAssetIcon: () => <span />,
}));
vi.mock('@renderer/components/display/playlist-icon', () => ({ PlaylistIcon: () => <span /> }));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.open = true;
  fixture.snapshot = { playlists: [{ id: 'p', name: 'Sunday', icon: null }] };
  fixture.content = {
    presentations: [{ id: 'd', title: 'Welcome deck' }], lyrics: [{ id: 'l', title: 'Welcome song' }],
    mediaAssets: [{ id: 'i', name: 'Photo', type: 'image' }, { id: 'v', name: 'Clip', type: 'video' }, { id: 'a', name: 'Music', type: 'audio' }],
    presentationThemes: [{ id: 'pt', name: 'Deck theme' }], lyricThemes: [{ id: 'lt', name: 'Song theme' }],
  };
  fixture.overlay.overlays = [{ id: 'o', name: 'Logo' }];
  fixture.stage.stages = [{ id: 's', name: 'Stage' }];
  fixture.automations = [{ id: 'r', name: 'Run show', description: 'Start service' }];
});
afterEach(cleanup);

function search(text: string) {
  const input = screen.getByRole('combobox', { name: 'Search commands' });
  fireEvent.change(input, { target: { value: text } });
  return input;
}
function choose(text: string) {
  search(text);
  fireEvent.click(screen.getByRole('option', { name: new RegExp(text, 'i') }));
}

it('searches and opens each project asset in its owning workbench', async () => {
  render(<CommandPalette />);
  const input = screen.getByRole('combobox', { name: 'Search commands' });
  await waitFor(() => expect(document.activeElement).toBe(input));
  choose('Sunday');
  expect(fixture.navigation.setCurrentPlaylistId).toHaveBeenCalledWith('p');
  expect(fixture.workbench.setWorkbenchMode).toHaveBeenCalledWith('show');
  choose('Welcome deck');
  expect(fixture.navigation.browseItem).toHaveBeenCalledWith({ type: 'presentation', id: 'd' });
  choose('Welcome song');
  expect(fixture.navigation.browseItem).toHaveBeenCalledWith({ type: 'lyric', id: 'l' });
  choose('Logo');
  expect(fixture.overlay.setCurrentOverlayId).toHaveBeenCalledWith('o');
  choose('Song theme');
  expect(fixture.theme.openThemeEditor).toHaveBeenCalledWith('lyric', 'lt');
  choose('Deck theme');
  expect(fixture.theme.openThemeEditor).toHaveBeenCalledWith('presentation', 'pt');
  choose('Stage');
  expect(fixture.stage.setCurrentStageId).toHaveBeenCalledWith('s');
  expect(fixture.close).toHaveBeenCalledTimes(7);
}, 20000);

it('opens media and automations without performing live actions', () => {
  render(<CommandPalette />);
  choose('Photo');
  expect(fixture.setMediaLayerAsset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  expect(fixture.workbench.setDrawerTab).toHaveBeenCalledWith('image');
  expect(fixture.setMediaLayerAsset).toHaveBeenCalledWith('i');
  choose('Clip');
  expect(fixture.armVideo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  choose('Music');
  expect(fixture.armAudio).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  choose('Run show');
  expect(fixture.armVideo).toHaveBeenCalledWith('v');
  expect(fixture.armAudio).toHaveBeenCalledWith('a');
  expect(fixture.setCurrentAutomationId).toHaveBeenCalledWith('r');
  expect(fixture.workbench.setWorkbenchMode).toHaveBeenCalledWith('automation-editor');
  expect(fixture.runAutomation).not.toHaveBeenCalled();
}, 20000);

it('requires a fresh plain Enter to open results and offers a way back from media', () => {
  render(<CommandPalette />);
  const input = search('Clip');
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  fireEvent.keyDown(input, { key: 'Enter', repeat: true });
  expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  const play = screen.getByRole('button', { name: 'Play' });
  act(() => play.focus());
  fireEvent.keyDown(play, { key: ' ' });
  fireEvent(window, new Event('blur'));
  fireEvent.keyUp(play, { key: ' ' });
  expect(fixture.armVideo).not.toHaveBeenCalled();
  fireEvent.keyDown(play, { key: ' ', ctrlKey: true });
  fireEvent.keyUp(play, { key: ' ' });
  expect(fixture.armVideo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('combobox')).toBeTruthy();
  expect(fixture.close).not.toHaveBeenCalled();
}, 20000);

it('wraps keyboard selection, handles empty results and resets search after closing', () => {
  const view = render(<CommandPalette />);
  let input = search('Welcome');
  expect(screen.getAllByRole('option')).toHaveLength(2);
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(screen.getByRole('option', { selected: true }).textContent).toContain('Welcome song');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(screen.getByRole('option', { selected: true }).textContent).toContain('Welcome deck');
  expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(false);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(fixture.navigation.browseItem).toHaveBeenCalledWith({ type: 'presentation', id: 'd' });
  input = search('missing');
  expect(screen.getByText('No matches')).toBeTruthy();
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(fixture.close).toHaveBeenCalledOnce();
  fixture.open = false;
  view.rerender(<CommandPalette />);
  fixture.open = true;
  view.rerender(<CommandPalette />);
  expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('');
}, 20000);

it('shows loading until project data arrives and limits results', async () => {
  fixture.snapshot = null;
  const view = render(<DeferredAppOverlays />);
  const input = await screen.findByRole('combobox');
  expect(screen.getByText('Loading…')).toBeTruthy();
  fixture.snapshot = { playlists: [] };
  fixture.content.presentations = Array.from({ length: 60 }, (_, index) => ({ id: String(index), title: 'Deck ' + index }));
  await act(async () => { view.rerender(<DeferredAppOverlays />); });
  expect(screen.getAllByRole('option')).toHaveLength(50);
  fireEvent.change(input, { target: { value: 'Start service' } });
  expect(screen.getByRole('option').textContent).toContain('Run show');
  fixture.open = false;
  view.rerender(<DeferredAppOverlays />);
  expect(screen.queryByRole('combobox')).toBeNull();
}, 20000);
