// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Toaster } from '@lumacast/ui';
import { CrashRecoveryBridge } from '@renderer/application/crash-recovery';
import { ErrorBoundary } from '@renderer/components/feedback/error-boundary';
import { PanelErrorBoundary, SIMULATE_PANEL_ERROR_EVENT } from '@renderer/components/feedback/panel-error-boundary';
import type { RecoveryInfo } from '@renderer/runtime/cast-gateway';

const fixture = vi.hoisted(() => ({
  request: vi.fn<() => Promise<RecoveryInfo>>(),
  report: vi.fn(),
  reload: vi.fn(),
  restore: vi.fn(),
  selectPlaylist: vi.fn(),
  snapshot: null as null | { playlistEntries: Array<{ id: string; playlistId: string }> },
  navigation: {
    currentOutputItemRef: null as null | { type: 'presentation'; id: string },
    currentOutputPlaylistEntryId: null as string | null,
    currentPlaylistId: null as string | null,
    currentPlaylistRows: [] as Array<{ id: string }>,
  },
  liveSlide: null as null | { id: string },
}));
vi.mock('@renderer/runtime/recovery-info', () => ({ requestRecoveryInfo: fixture.request }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { reportLiveState: fixture.report, reloadRenderer: fixture.reload } }));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ snapshot: fixture.snapshot }) }));
vi.mock('@renderer/contexts/navigation-context', () => ({
  useNavigationState: () => fixture.navigation,
  useNavigationActions: () => ({ setCurrentPlaylistId: fixture.selectPlaylist }),
}));
vi.mock('@renderer/contexts/slide-context', () => ({ useSlides: () => ({ liveSlide: fixture.liveSlide, restoreLiveSlide: fixture.restore }) }));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.snapshot = null;
  fixture.navigation = { currentOutputItemRef: null, currentOutputPlaylistEntryId: null, currentPlaylistId: null, currentPlaylistRows: [] };
  fixture.liveSlide = null;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('holds back live reporting until recovery can select the playlist and restore its slide', async () => {
  let resolve!: (info: RecoveryInfo) => void;
  fixture.request.mockReturnValue(new Promise((done) => { resolve = done; }));
  const pending = { itemRef: { type: 'presentation' as const, id: 'deck' }, playlistEntryId: 'entry', slideId: 'slide' };
  render(<Toaster />);
  const view = render(<CrashRecoveryBridge />);
  expect(fixture.report).not.toHaveBeenCalled();
  await act(async () => { resolve({ recovered: true, liveState: pending }); });
  expect(screen.getByRole('region', { name: 'Notifications' }).contains(screen.getByRole('status'))).toBe(true);
  expect(screen.getByRole('status').textContent).toContain('Cast recovered from a display crash');
  expect(fixture.report).not.toHaveBeenCalled();
  fixture.snapshot = { playlistEntries: [{ id: 'entry', playlistId: 'playlist' }] };
  view.rerender(<CrashRecoveryBridge />);
  expect(fixture.selectPlaylist).toHaveBeenCalledWith('playlist');
  expect(fixture.restore).not.toHaveBeenCalled();
  fixture.navigation.currentPlaylistId = 'playlist';
  view.rerender(<CrashRecoveryBridge />);
  expect(fixture.restore).not.toHaveBeenCalled();
  fixture.navigation.currentPlaylistRows = [{ id: 'entry' }];
  view.rerender(<CrashRecoveryBridge />);
  expect(fixture.restore).toHaveBeenCalledWith(pending.itemRef, 'slide', 'entry');
  fixture.navigation.currentOutputItemRef = pending.itemRef;
  fixture.navigation.currentOutputPlaylistEntryId = 'entry';
  fixture.liveSlide = { id: 'slide' };
  view.rerender(<CrashRecoveryBridge />);
  expect(fixture.report).toHaveBeenLastCalledWith(pending);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  fixture.liveSlide = null;
  view.rerender(<CrashRecoveryBridge />);
  expect(fixture.report).toHaveBeenLastCalledWith(null);
});

it('restores a slide without a missing playlist entry', async () => {
  fixture.snapshot = { playlistEntries: [] };
  fixture.request.mockResolvedValue({ recovered: true, liveState: {
    itemRef: { type: 'lyric', id: 'song' }, playlistEntryId: 'removed', slideId: 's1',
  } });
  render(<><Toaster /><CrashRecoveryBridge /></>);
  await waitFor(() => expect(fixture.restore).toHaveBeenCalledWith({ type: 'lyric', id: 'song' }, 's1', null));
  expect(fixture.selectPlaylist).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
});

it('resumes reporting on a failed recovery check and ignores a response after unmount', async () => {
  fixture.request.mockRejectedValueOnce(new Error('bridge unavailable'));
  render(<Toaster />);
  const view = render(<CrashRecoveryBridge />);
  await waitFor(() => expect(fixture.report).toHaveBeenCalledWith(null));
  expect(screen.queryByRole('status')).toBeNull();
  view.unmount();
  fixture.report.mockClear();
  let resolve!: (info: RecoveryInfo) => void;
  fixture.request.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const next = render(<CrashRecoveryBridge />);
  next.unmount();
  await act(async () => { resolve({ recovered: true, liveState: null }); });
  expect(fixture.report).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
});

function BrokenPanel(): never { throw new Error('Render failure'); }

it('shows a renderer-level fallback and reloads through the recovery bridge', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<ErrorBoundary><BrokenPanel /></ErrorBoundary>);
  expect(screen.getByRole('alert').textContent).toContain('Render failure');
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(fixture.reload).toHaveBeenCalledOnce();
});

it('contains a panel failure and remounts only that panel on reload', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let broken = true;
  function Panel() {
    if (broken) return <BrokenPanel />;
    return <span>Panel ready</span>;
  }
  render(<><span>Live output</span><PanelErrorBoundary region="Properties"><Panel /></PanelErrorBoundary></>);
  expect(screen.getByRole('alert').getAttribute('data-panel-region')).toBe('Properties');
  expect(screen.getByText('Live output')).toBeTruthy();
  broken = false;
  fireEvent.click(screen.getByRole('button', { name: 'Reload panel' }));
  expect(screen.getByText('Panel ready')).toBeTruthy();
});

it('targets simulated panel failures and removes listeners when a region unmounts', () => {
  const view = render(<><PanelErrorBoundary region="Properties">Properties ready</PanelErrorBoundary>
    <PanelErrorBoundary region="Canvas">Canvas ready</PanelErrorBoundary></>);
  act(() => { window.dispatchEvent(new CustomEvent(SIMULATE_PANEL_ERROR_EVENT, { detail: 'Canvas' })); });
  expect(screen.getByText('Properties ready')).toBeTruthy();
  expect(screen.getByRole('alert').getAttribute('data-panel-region')).toBe('Canvas');
  fireEvent.click(screen.getByRole('button', { name: 'Reload panel' }));
  act(() => { window.dispatchEvent(new Event(SIMULATE_PANEL_ERROR_EVENT)); });
  expect(screen.getAllByRole('alert')).toHaveLength(2);
  view.unmount();
  act(() => { window.dispatchEvent(new Event(SIMULATE_PANEL_ERROR_EVENT)); });
});
