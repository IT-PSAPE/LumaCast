// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject, createDefaultStreamServiceSettings, type StreamAPI, type StreamRuntimeStatus } from '@lumacast/stream-model';
import { ConfirmProvider, Toaster, useToast } from '@lumacast/ui';
import { useYouTubeChannel } from '../../../packages/stream-studio/src/features/channels/use-youtube-channel';
import { YouTubeChannelCard } from '../../../packages/stream-studio/src/features/channels/youtube-channel-card';
import { useRecording } from '../../../packages/stream-studio/src/features/recording/use-recording';
import { providerSessions } from '../../../packages/stream-studio/src/shared/provider-session';
import { describeProblem } from '../../../packages/stream-studio/src/shared/problem';

const NOW = Date.parse('2026-12-24T09:20:00Z');
const MINUTE = 60_000;
const NOT_ENABLED = new Error("Error invoking remote method 'stream:list-youtube-broadcasts': Error: This YouTube channel is not enabled for live streaming.");
const SHORT = 'YouTube channel not eligible for streaming';
const broadcast = { id: 'broadcast1', title: 'Sunday Service', description: '', scheduledStartTime: '2026-12-27T10:00:00.000Z', privacy: 'public', status: 'ready', thumbnailUrl: '' };

function createApi(list: () => Promise<unknown>) {
  return {
    getYouTubeAccount: vi.fn(async () => ({ channelId: 'channel', channelTitle: 'Example Church' })),
    disconnectYouTubeAccount: vi.fn(async () => undefined),
    connectYouTubeAccount: vi.fn(async () => ({ channelId: 'channel', channelTitle: 'Example Church' })),
    listYouTubeBroadcasts: vi.fn(list),
    getYouTubeLiveDetails: vi.fn(async () => null),
    openExternal: vi.fn(async () => undefined),
  };
}
type Api = ReturnType<typeof createApi>;

const chosen = () => {
  const settings = createDefaultStreamServiceSettings();
  settings.youtube.broadcastId = broadcast.id;
  return settings;
};

/** The window with its notifications stays; the card comes and goes with the page. */
function Page({ api, open = true, status = 'stopped' }: { api: Api; open?: boolean; status?: StreamRuntimeStatus['state'] }) {
  return <ConfirmProvider>
    {open ? <YouTubeChannelCard
      api={api as unknown as StreamAPI} settings={chosen()} onChange={vi.fn()} status={{ state: status }} outputActive={status === 'live'}
      startedAt={null} now={NOW} onGoLive={vi.fn()} onGoLiveNow={vi.fn()} onStop={vi.fn()} onOpenDashboard={vi.fn()} onOpenSettings={vi.fn()}
    /> : null}
    <Toaster />
  </ConfirmProvider>;
}
const card = () => within(screen.getByRole('region', { name: 'YouTube' }));
const notifications = () => screen.queryAllByRole('alert').filter((element) => element.closest('[aria-label="Notifications"]'));
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(async () => {
  act(() => { useToast().dismissAll(); });
  await waitFor(() => expect(notifications()).toHaveLength(0));
  cleanup();
  vi.useRealTimers();
});

it('says a channel is not eligible once, keeps the short text on the card, and asks YouTube again only when it is old', async () => {
  const api = createApi(async () => { throw NOT_ENABLED; });
  const view = render(<Page api={api} />);
  await waitFor(() => expect(notifications()).toHaveLength(1));
  expect(notifications()[0]!.textContent).toContain('no live streaming restrictions');
  expect(card().getByText(SHORT)).toBeTruthy();
  await press('Check Eligibility');
  expect(api.openExternal).toHaveBeenCalledWith('https://www.youtube.com/features');
  // Back from YouTube, Retry is still there.
  expect(within(notifications()[0]!).getByRole('button', { name: 'Retry' })).toBeTruthy();
  await press('Dismiss');
  await waitFor(() => expect(notifications()).toHaveLength(0));

  const visit = async () => {
    view.rerender(<Page api={api} open={false} />);
    view.rerender(<Page api={api} />);
    // There from the first moment, not after YouTube has answered.
    expect(card().getByText(SHORT)).toBeTruthy();
    expect(card().queryByText('Loading streams…')).toBeNull();
    await act(async () => { await Promise.resolve(); });
    expect(card().getByText(SHORT)).toBeTruthy();
    expect(notifications()).toHaveLength(0);
  };
  await visit();
  expect(api.listYouTubeBroadcasts).toHaveBeenCalledTimes(1);
  vi.setSystemTime(NOW + 6 * MINUTE);
  await visit();
  await visit();
  expect(api.listYouTubeBroadcasts).toHaveBeenCalledTimes(2);
});

it('tries again from the notification, and says how that went', async () => {
  let eligible = false;
  const api = createApi(async () => { if (!eligible) throw NOT_ENABLED; return [broadcast]; });
  render(<Page api={api} />);
  await screen.findByRole('button', { name: 'Retry' });
  await press('Retry');
  expect(api.listYouTubeBroadcasts).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(notifications()).toHaveLength(1));
  eligible = true;
  await press('Retry');
  expect(await screen.findByText('YouTube is ready')).toBeTruthy();
  expect(notifications()).toHaveLength(0);
  expect(card().queryByText(SHORT)).toBeNull();
});

it('offers to sign in again when the sign-in is over', async () => {
  let signedIn = false;
  const api = createApi(async () => { if (!signedIn) throw new Error('Google token refresh failed: invalid_grant'); return [broadcast]; });
  api.connectYouTubeAccount.mockImplementation(async () => { signedIn = true; return { channelId: 'channel', channelTitle: 'Example Church' }; });
  render(<Page api={api} />);
  await waitFor(() => expect(notifications()).toHaveLength(1));
  expect(card().getByText('Your YouTube session expired')).toBeTruthy();
  await act(async () => { fireEvent.click(within(notifications()[0]!).getByRole('button', { name: 'Reconnect' })); });
  expect(await screen.findByText('YouTube connected')).toBeTruthy();
  expect(card().queryByRole('button', { name: 'Reconnect' })).toBeNull();
});

it('also lets go of the selected stream when a disconnect works the second time', async () => {
  const api = createApi(async () => [broadcast]);
  api.disconnectYouTubeAccount.mockRejectedValueOnce(new Error('EBUSY'));
  const onChange = vi.fn();
  const settings = createDefaultStreamServiceSettings();
  settings.youtube.broadcastId = broadcast.id;
  render(<Toaster />);
  const { result } = renderHook(() => useYouTubeChannel({ api: api as unknown as StreamAPI, settings, onChange, status: { state: 'stopped' }, outputActive: false }));
  await waitFor(() => expect(result.current.account).not.toBeNull());
  await act(async () => { await result.current.disconnectAccount(); });
  await waitFor(() => expect(notifications()).toHaveLength(1));
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(within(notifications()[0]!).getByRole('button', { name: 'Retry' })); });
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ youtube: expect.objectContaining({ broadcastId: '' }) }));
});

it('asks YouTube for live details only while they are shown', async () => {
  const api = createApi(async () => [broadcast]);
  const view = render(<Page api={api} />);
  await waitFor(() => expect(api.listYouTubeBroadcasts).toHaveBeenCalledOnce());
  await act(async () => { await Promise.resolve(); });
  expect(api.getYouTubeLiveDetails).not.toHaveBeenCalled();
  view.rerender(<Page api={api} status="live" />);
  await waitFor(() => expect(api.getYouTubeLiveDetails).toHaveBeenCalledWith('broadcast1'));
});

it.each([
  ['Could not reach YouTube. Check your internet connection and try again.', 'Could not reach YouTube', 'Check your internet connection and try again.', undefined],
  ['YouTube refused the request: The start time is in the past.', 'YouTube refused the request', 'The start time is in the past.', undefined],
  ['YouTube denied access. Reconnect your account or check that the channel is eligible for live streaming.', 'YouTube denied access', 'Reconnect your account or check that the channel is eligible for live streaming.', 'Check Eligibility'],
  ['This Zoom account is not eligible to stream live. Check its account plan and meeting permissions.', 'This Zoom account is not eligible to stream live', 'Check its account plan and meeting permissions.', undefined],
  ["Could not start recording: Error invoking remote method 'stream:open-recording': Error: ENOSPC: no space left on device, open", 'Could not start recording', 'The disk is full. Free some space, then try again.', undefined],
  ['Saved Sunday Service 10.30.mkv', 'Saved Sunday Service 10.30.mkv', undefined, undefined],
  ['Something went wrong.', 'Something went wrong', undefined, undefined],
])('splits "%s" into what happened and what to do', (message, title, description, link) => {
  expect(describeProblem(message)).toMatchObject({ title, description, ...(link ? { link: { label: link } } : { link: undefined }) });
});

it('says why a recording did not start, and starts it again from there', async () => {
  class Recorder { static isTypeSupported() { return true; } }
  vi.stubGlobal('MediaRecorder', Recorder);
  const openRecording = vi.fn(async () => { throw new Error("Error invoking remote method 'stream:open-recording': Error: ENOSPC: no space left on device, open"); });
  const api = { openRecording, loadRecordingPreferences: async () => null, listRecoveryFiles: async () => [] } as unknown as StreamAPI;
  render(<Toaster />);
  const setActionError = vi.fn();
  const { result } = renderHook(() => useRecording({
    api, appName: 'LumaCast', project: createDefaultProject('darwin'), programCanvasRef: { current: {} as HTMLCanvasElement },
    ensureMixer: () => ({ resume: async () => undefined }) as never, setActionError, working: false, setWorking: vi.fn(),
  }));
  await act(async () => { await result.current.startRecording(); });
  const calls = openRecording.mock.calls.length;
  expect(calls).toBeGreaterThan(0);
  expect(notifications()[0]!.textContent).toContain('Could not start recordingThe disk is full.');
  await press('Retry');
  expect(openRecording).toHaveBeenCalledTimes(calls * 2);
  expect(notifications()).toHaveLength(1);
  vi.unstubAllGlobals();
});

it('ends a live stream only once that is confirmed', async () => {
  const api = createApi(async () => [{ ...broadcast, status: 'live' }]);
  const onStop = vi.fn();
  render(<ConfirmProvider><YouTubeChannelCard
    api={api as unknown as StreamAPI} settings={chosen()} onChange={vi.fn()} status={{ state: 'live', reducedBitrateKbps: 4200, bitrateKbps: 4100 }} outputActive
    startedAt={NOW - MINUTE} now={NOW} onGoLive={vi.fn()} onGoLiveNow={vi.fn()} onStop={onStop} onOpenDashboard={vi.fn()} onOpenSettings={vi.fn()}
  /></ConfirmProvider>);
  await act(async () => { await Promise.resolve(); });
  expect(card().getByText(/Reduced quality/)).toBeTruthy();
  await press('End YouTube stream');
  expect(within(screen.getByRole('alertdialog')).getByText('It stops for everyone watching and cannot be started again.')).toBeTruthy();
  await press('Cancel');
  expect(onStop).not.toHaveBeenCalled();
  await press('End YouTube stream');
  await press('End Stream');
  expect(onStop).toHaveBeenCalledOnce();
});

it('does not offer a stream YouTube no longer lists', async () => {
  const next = { ...broadcast, id: 'broadcast2', title: 'Next Sunday' };
  let list = [broadcast, next];
  const api = createApi(async () => list);
  const view = render(<Page api={api} />);
  await waitFor(() => expect(card().getByText(/Sunday Service/)).toBeTruthy());
  expect(card().getByRole('button', { name: 'Start YouTube' })).toHaveProperty('disabled', false);
  list = [next];
  await act(async () => { await providerSessions(api as unknown as StreamAPI).youtube.check(true); });
  view.rerender(<Page api={api} />);
  expect(card().queryByText(/Sunday Service/)).toBeNull();
  expect(card().getByRole('button', { name: 'Start YouTube' })).toHaveProperty('disabled', true);
});

it('says on the card when viewers do not see the stream, and offers to go live at once', async () => {
  const api = createApi(async () => [broadcast]);
  const onGoLiveNow = vi.fn();
  const at = (status: StreamRuntimeStatus) => <ConfirmProvider><YouTubeChannelCard
    api={api as unknown as StreamAPI} settings={chosen()} onChange={vi.fn()} status={status} outputActive
    startedAt={NOW - MINUTE} now={NOW} onGoLive={vi.fn()} onGoLiveNow={onGoLiveNow} onStop={vi.fn()} onOpenDashboard={vi.fn()} onOpenSettings={vi.fn()}
  /></ConfirmProvider>;
  const view = render(at({ state: 'connecting', startsAt: NOW + 60 * MINUTE, message: 'Goes live at 10 AM' }));
  await act(async () => { await Promise.resolve(); });
  expect(card().getByText('Not live yet')).toBeTruthy();
  expect(card().getByText('Goes live at 10 AM')).toBeTruthy();
  await press('Go Live Now');
  expect(onGoLiveNow).toHaveBeenCalledOnce();
  view.rerender(at({ state: 'live', bitrateKbps: 6000 }));
  expect(card().getByText('Live 00:01:00')).toBeTruthy();
  expect(card().queryByRole('button', { name: 'Go Live Now' })).toBeNull();
  view.rerender(at({ state: 'live', bitrateKbps: 0, notSending: true }));
  expect(card().getByText('Not sending')).toBeTruthy();
  expect(card().getByText('Nothing is reaching YouTube')).toBeTruthy();
  view.rerender(at({ state: 'live', unconfirmed: true }));
  expect(card().getByText('Sending 00:01:00')).toBeTruthy();
});
