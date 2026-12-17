import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRecoveryInfoRequestForTests } from '../../../../../apps/cast/renderer/runtime/recovery-info';
import { CrashRecoveryBridge } from '../../../../../apps/cast/renderer/application/crash-recovery';

const mocks = vi.hoisted(() => ({
  snapshot: { playlistEntries: [] as Array<{ id: string; playlistId: string }> } as { playlistEntries: Array<{ id: string; playlistId: string }> } | null,
  nav: {
    currentOutputItemRef: null as { type: string; id: string } | null,
    currentOutputPlaylistEntryId: null as string | null,
    currentPlaylistId: 'pl1' as string | null,
    currentPlaylistRows: [] as Array<{ id: string }>,
  },
  setCurrentPlaylistId: vi.fn(),
  liveSlide: null as { id: string } | null,
  restoreLiveSlide: vi.fn(() => true),
}));

vi.mock('../../../../../apps/cast/renderer/contexts/app-context', () => ({ useCast: () => ({ snapshot: mocks.snapshot }) }));
vi.mock('../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigationState: () => mocks.nav,
  useNavigationActions: () => ({ setCurrentPlaylistId: mocks.setCurrentPlaylistId }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({ liveSlide: mocks.liveSlide, restoreLiveSlide: mocks.restoreLiveSlide }),
}));

const live = { itemRef: { type: 'presentation', id: 'p1' }, playlistEntryId: 'e1', slideId: 's1' } as const;
const api = { takeRecoveryInfo: vi.fn(), reportLiveState: vi.fn() };

beforeEach(() => {
  resetRecoveryInfoRequestForTests();
  api.takeRecoveryInfo.mockReset();
  api.reportLiveState.mockReset();
  mocks.restoreLiveSlide.mockClear();
  mocks.setCurrentPlaylistId.mockClear();
  mocks.snapshot = { playlistEntries: [{ id: 'e1', playlistId: 'pl1' }] };
  mocks.nav = { currentOutputItemRef: null, currentOutputPlaylistEntryId: null, currentPlaylistId: 'pl1', currentPlaylistRows: [{ id: 'e1' }] };
  mocks.liveSlide = null;
  (window as unknown as { castApi: unknown }).castApi = api;
});
afterEach(() => {
  cleanup();
  delete (window as unknown as { castApi?: unknown }).castApi;
});

describe('CrashRecoveryBridge', () => {
  it('shows no banner and reports nothing live after a normal start', async () => {
    api.takeRecoveryInfo.mockResolvedValue({ recovered: false, liveState: null });
    render(<CrashRecoveryBridge />);
    await waitFor(() => expect(api.reportLiveState).toHaveBeenCalledWith(null));
    expect(screen.queryByText('Cast recovered from a display crash')).toBeNull();
    expect(mocks.restoreLiveSlide).not.toHaveBeenCalled();
  });

  it('shows a non-blocking banner and restores the previous live slide after recovery', async () => {
    api.takeRecoveryInfo.mockResolvedValue({ recovered: true, liveState: live });
    render(<CrashRecoveryBridge />);
    expect(await screen.findByText('Cast recovered from a display crash')).toBeTruthy();
    expect(screen.getByRole('status')).toBeTruthy();
    await waitFor(() => expect(mocks.restoreLiveSlide).toHaveBeenCalledWith(live.itemRef, 's1', 'e1'));
  });

  it('does not overwrite main-held state with an empty live state before the restore has run', async () => {
    mocks.snapshot = null; // project not loaded yet
    api.takeRecoveryInfo.mockResolvedValue({ recovered: true, liveState: live });
    render(<CrashRecoveryBridge />);
    await screen.findByText('Cast recovered from a display crash');
    expect(api.reportLiveState).not.toHaveBeenCalled();
  });

  it('switches to the live row playlist before restoring', async () => {
    mocks.snapshot = { playlistEntries: [{ id: 'e1', playlistId: 'pl2' }] };
    api.takeRecoveryInfo.mockResolvedValue({ recovered: true, liveState: live });
    render(<CrashRecoveryBridge />);
    await waitFor(() => expect(mocks.setCurrentPlaylistId).toHaveBeenCalledWith('pl2'));
    expect(mocks.restoreLiveSlide).not.toHaveBeenCalled();
  });

  it('can be dismissed', async () => {
    api.takeRecoveryInfo.mockResolvedValue({ recovered: true, liveState: null });
    render(<CrashRecoveryBridge />);
    await screen.findByText('Cast recovered from a display crash');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Cast recovered from a display crash')).toBeNull();
  });

  it('reports the live item, row and slide when output is live', async () => {
    api.takeRecoveryInfo.mockResolvedValue({ recovered: false, liveState: null });
    mocks.nav = { ...mocks.nav, currentOutputItemRef: { type: 'lyric', id: 'l9' }, currentOutputPlaylistEntryId: 'e3' };
    mocks.liveSlide = { id: 'sl7' };
    render(<CrashRecoveryBridge />);
    await waitFor(() => expect(api.reportLiveState).toHaveBeenCalledWith({
      itemRef: { type: 'lyric', id: 'l9' }, playlistEntryId: 'e3', slideId: 'sl7',
    }));
  });

  it('falls back to normal reporting when the recovery request fails', async () => {
    api.takeRecoveryInfo.mockRejectedValue(new Error('ipc down'));
    render(<CrashRecoveryBridge />);
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(api.reportLiveState).toHaveBeenCalledWith(null));
  });
});
