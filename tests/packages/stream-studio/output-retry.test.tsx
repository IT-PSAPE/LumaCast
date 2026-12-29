// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProject, createDefaultStreamServiceSettings, updateStreamServiceSettings, type StreamAPI, type StreamRuntimeStatus } from '@lumacast/stream-model';
import { Toaster, useToast } from '@lumacast/ui';
import { useStreaming } from '../../../packages/stream-studio/src/features/streaming/use-streaming';
import { providerSessions } from '../../../packages/stream-studio/src/shared/provider-session';

/** Hands over its last piece and stops only when the test says so, like a recorder with a queue behind it. */
class Recorder extends EventTarget {
  static isTypeSupported() { return true; }
  state = 'inactive';
  constructor() { super(); recorders.push(this); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
}
let recorders: Recorder[] = [];
class Stream { getVideoTracks() { return []; } getTracks() { return []; } }

const messages = () => screen.queryAllByRole('alert').map((element) => element.textContent);
const press = async (name: string) => {
  const front = screen.getAllByRole('alert').find((element) => !element.hasAttribute('inert'))!;
  await act(async () => { fireEvent.click(within(front).getByRole('button', { name })); });
};

const SUNDAY = { id: 'sunday', title: 'Sunday Service', description: '', scheduledStartTime: '2027-01-03T10:00:00Z', privacy: 'public', status: 'ready', thumbnailUrl: '' } as const;

function setUp(broadcastId = '') {
  const startStreaming = vi.fn(async (_destination: string, _settings: unknown, id: string) => id);
  const stopStreaming = vi.fn(async () => false);
  const restartStreaming = vi.fn(async () => undefined);
  const settings = updateStreamServiceSettings(createDefaultStreamServiceSettings(), { service: 'youtube', streamKey: 'abcd-efgh', ...(broadcastId ? { youtube: { ...createDefaultStreamServiceSettings().youtube, broadcastId } } : {}) });
  const listeners = new Set<(status: StreamRuntimeStatus) => void>();
  const api = {
    loadStreamServiceSettings: async () => settings,
    // YouTube's encoder says at what rate it wants pictures.
    onStreamStatus: (listener: (status: StreamRuntimeStatus) => void) => { listeners.add(listener); queueMicrotask(() => listener({ state: 'connecting', outputId: 'youtube', frameRate: 30 })); return () => { listeners.delete(listener); }; },
    startStreaming, stopStreaming, restartStreaming, openExternal: vi.fn(),
    startYouTubeStreaming: vi.fn(async () => 'youtube'), saveStreamServiceSettings: vi.fn(async () => undefined), getYouTubeAccount: vi.fn(async () => null),
    goLiveOnYouTubeNow: vi.fn(async () => undefined),
    connectYouTubeAccount: vi.fn(async () => ({ channelId: 'channel', channelTitle: 'Example Church' })), listYouTubeBroadcasts: vi.fn(async (): Promise<unknown[]> => []),
  } as unknown as StreamAPI;
  const project = createDefaultProject('darwin');
  const canvas = { current: { captureStream: () => new Stream() } as unknown as HTMLCanvasElement };
  const mixer = { resume: async () => undefined, destinationFor: () => ({ stream: { getAudioTracks: () => [] } }) } as never;
  const setActionError = vi.fn();
  const mayControl = vi.fn(() => true);
  render(<Toaster />);
  const { result } = renderHook(() => useStreaming({ api, project, programCanvasRef: canvas, ensureMixer: () => mixer, setActionError, mayControl }));
  const goLive = async () => {
    await waitFor(() => expect(result.current.streamServiceSettingsLoaded).toBe(true));
    await act(async () => { result.current.goLiveForService('youtube'); });
    await waitFor(() => expect(recorders.at(-1)?.state).toBe('recording'));
  };
  const report = (status: StreamRuntimeStatus) => act(async () => { for (const listener of listeners) listener({ outputId: 'youtube', ...status }); });
  return { api, result, goLive, report, startStreaming, stopStreaming, restartStreaming, setActionError, mayControl };
}

beforeEach(() => { recorders = []; vi.stubGlobal('MediaRecorder', Recorder); vi.stubGlobal('MediaStream', Stream); });
afterEach(async () => {
  act(() => { useToast().dismissAll(); });
  await waitFor(() => expect(messages()).toHaveLength(0));
  cleanup();
  vi.unstubAllGlobals();
});

it('repeats a stop that failed, and never goes live again because of it', async () => {
  const { goLive, result, startStreaming, stopStreaming } = setUp();
  await goLive();
  stopStreaming.mockRejectedValueOnce(new Error('YouTube could not end the stream.'));
  await act(async () => { result.current.stopStreaming('youtube'); });
  await waitFor(() => expect(messages()).toHaveLength(1));
  expect(result.current.outputStatuses.youtube?.state).toBe('error');
  await press('Retry');
  expect(stopStreaming).toHaveBeenCalledTimes(2);
  expect(startStreaming).toHaveBeenCalledTimes(1);
  expect(result.current.outputStatuses.youtube?.state).toBe('stopped');
  await waitFor(() => expect(messages()).toHaveLength(0));
});

it('keeps the notification while the failed stream is still ending, and starts once it has', async () => {
  const { goLive, report, startStreaming, stopStreaming, setActionError } = setUp();
  await goLive();
  let ended!: () => void;
  stopStreaming.mockImplementationOnce(() => new Promise((resolve) => { ended = () => resolve(false); }));
  await report({ state: 'error', message: 'The streaming server could not be reached.' });
  await waitFor(() => expect(messages()).toHaveLength(1));
  await press('Retry');
  expect(setActionError).toHaveBeenCalledWith('The last stream is still ending. Retry in a moment.');
  expect(messages()).toHaveLength(1);
  expect(stopStreaming).toHaveBeenCalledOnce();
  await act(async () => { ended(); });
  await press('Retry');
  expect(startStreaming).toHaveBeenCalledTimes(2);
});

it('leaves the output alone while somebody else controls Stream', async () => {
  const { result, startStreaming, mayControl } = setUp();
  startStreaming.mockRejectedValueOnce(new Error('YouTube denied the stream.'));
  await waitFor(() => expect(result.current.streamServiceSettingsLoaded).toBe(true));
  await act(async () => { result.current.goLiveForService('youtube'); });
  await waitFor(() => expect(messages()).toHaveLength(1));
  mayControl.mockReturnValue(false);
  await press('Retry');
  expect(startStreaming).toHaveBeenCalledTimes(1);
  expect(messages()).toHaveLength(1);
});

it('takes back an output that asked to reconnect once the account is signed in again, from wherever', async () => {
  const { api, result, startStreaming } = setUp();
  startStreaming.mockRejectedValueOnce(new Error('Your YouTube session expired. Reconnect your account.'));
  await waitFor(() => expect(result.current.streamServiceSettingsLoaded).toBe(true));
  await act(async () => { result.current.goLiveForService('youtube'); });
  await waitFor(() => expect(messages()).toHaveLength(1));
  expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  await act(async () => { await providerSessions(api).youtube.connect(); });
  await waitFor(() => expect(messages()).toHaveLength(0));
});

describe('a YouTube stream that is over', () => {
  /** Signed in, with Sunday Service chosen and live. */
  async function live() {
    const setup = setUp(SUNDAY.id);
    const session = providerSessions(setup.api).youtube;
    await act(async () => { await session.connect(); session.setItems(() => [SUNDAY as never]); });
    await setup.goLive();
    await setup.report({ state: 'live' });
    const offered = () => providerSessions(setup.api).youtube.getState().items.map(({ id }) => id);
    const chosen = () => setup.result.current.streamServiceSettings.youtube.broadcastId;
    expect([offered(), chosen()]).toEqual([['sunday'], 'sunday']);
    return { ...setup, offered, chosen };
  }

  it('leaves the list the moment the operator ends it', async () => {
    const { result, report, stopStreaming, offered, chosen } = await live();
    let ended!: (over: boolean) => void;
    stopStreaming.mockImplementationOnce(() => new Promise((resolve) => { ended = resolve; }));
    await act(async () => { result.current.stopStreaming('youtube'); });
    expect([offered(), chosen()]).toEqual([[], '']);
    expect(result.current.outputStatuses.youtube?.state).toBe('stopped');
    expect(result.current.isOutputActive('youtube')).toBe(true);
    // The encoder still reports what it flushes.
    await report({ state: 'live', bitrateKbps: 6000 });
    expect(result.current.outputStatuses.youtube?.state).toBe('stopped');
    await act(async () => { ended(true); });
    expect(result.current.isOutputActive('youtube')).toBe(false);
  });

  it('stays while the connection is lost, and leaves when that has lasted too long', async () => {
    const { result, report, restartStreaming, stopStreaming, offered, chosen } = await live();
    await act(async () => { recorders.at(-1)!.stop(); });
    expect(restartStreaming).toHaveBeenCalledOnce();
    await report({ state: 'connecting', reconnectAttempt: 1 });
    expect([offered(), chosen()]).toEqual([['sunday'], 'sunday']);
    expect(stopStreaming).not.toHaveBeenCalled();
    stopStreaming.mockResolvedValueOnce(true);
    await report({ state: 'error', message: 'The stream has ended. The connection was lost for 5 minutes.' });
    expect([offered(), chosen()]).toEqual([[], '']);
    expect(messages()).toHaveLength(1);
    // Nothing is left to try again.
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(result.current.outputStatuses.youtube?.state).not.toBe('live');
  });

  it('leaves when YouTube refuses to start it because it is over', async () => {
    const setup = setUp(SUNDAY.id);
    vi.mocked(setup.api.startYouTubeStreaming).mockRejectedValueOnce(new Error("Error invoking remote method 'stream:start-youtube-output': Error: This YouTube stream has already ended."));
    await waitFor(() => expect(setup.result.current.streamServiceSettingsLoaded).toBe(true));
    await act(async () => { setup.result.current.goLiveForService('youtube'); });
    await waitFor(() => expect(setup.result.current.streamServiceSettings.youtube.broadcastId).toBe(''));
    // Trying again would go to the saved stream key.
    expect(messages()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('takes Retry back when ending a stream in preview ended it for good', async () => {
    const setup = setUp(SUNDAY.id);
    await setup.goLive();
    let ended!: (over: boolean) => void;
    setup.stopStreaming.mockImplementationOnce(() => new Promise((resolve) => { ended = resolve; }));
    await setup.report({ state: 'error', message: 'The streaming server could not be reached.' });
    await waitFor(() => expect(messages()).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    await act(async () => { ended(true); });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    expect(messages()).toHaveLength(1);
    expect(setup.result.current.streamServiceSettings.youtube.broadcastId).toBe('');
  });

  it('can be started again when it never went live', async () => {
    const setup = setUp(SUNDAY.id);
    await setup.goLive();
    await act(async () => { setup.result.current.stopStreaming('youtube'); });
    await waitFor(() => expect(setup.result.current.isOutputActive('youtube')).toBe(false));
    expect(setup.result.current.streamServiceSettings.youtube.broadcastId).toBe('sunday');
  });
});

describe('telling whether a stream is live', () => {
  const texts = () => screen.queryAllByRole('region', { name: 'Notifications' }).map((element) => element.textContent).join(' ');

  it('keeps saying that a stream is not live yet until it is, whatever another output does, and can go live at once', async () => {
    const { api, goLive, report } = setUp('sunday');
    await goLive();
    const startsAt = Date.now() + 3_600_000;
    await report({ state: 'connecting', startsAt });
    expect(texts()).toMatch(/Not live yet.*Goes live/);
    await report({ state: 'connecting', outputId: 'zoom' });
    expect(texts()).toMatch(/Not live yet/);
    fireEvent.click(screen.getByRole('button', { name: 'Go Live Now' }));
    expect(api.goLiveOnYouTubeNow).toHaveBeenCalledWith('youtube');
    await report({ state: 'live', liveMs: 0 });
    await waitFor(() => expect(texts()).not.toMatch(/Not live yet/));
    expect(texts()).toMatch(/Live on YouTube/);
  });

  it('does not claim that YouTube shows a stream sent with a key', async () => {
    const { goLive, report } = setUp();
    await goLive();
    await report({ state: 'live', liveMs: 0 });
    expect(texts()).toMatch(/Sending to YouTube/);
    expect(texts()).not.toMatch(/Live on YouTube/);
  });

  it('starts the timer when the stream is live and leaves out the time without a connection', async () => {
    const { goLive, report, result } = setUp('sunday');
    await goLive();
    const shown = () => (Date.now() - result.current.outputStartedAt.youtube!) / 1000;
    expect(result.current.outputStartedAt.youtube).toBeUndefined();
    await report({ state: 'live', liveMs: 0 });
    expect(shown()).toBeCloseTo(0, 0);
    await report({ state: 'live', liveMs: 60_000 });
    expect(shown()).toBeCloseTo(60, 0);
    const before = result.current.outputStartedAt.youtube;
    await report({ state: 'live', liveMs: 60_900 });
    expect(result.current.outputStartedAt.youtube).toBe(before);
    await report({ state: 'connecting', reconnectAttempt: 1 });
    await report({ state: 'live', liveMs: 45_000 });
    expect(shown()).toBeCloseTo(45, 0);
  });
});
