// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject, createDefaultStreamServiceSettings, updateStreamServiceSettings, type StreamAPI } from '@lumacast/stream-model';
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

function setUp() {
  const startStreaming = vi.fn(async (_destination: string, _settings: unknown, id: string) => id);
  const stopStreaming = vi.fn(async () => undefined);
  const settings = updateStreamServiceSettings(createDefaultStreamServiceSettings(), { service: 'youtube', streamKey: 'abcd-efgh' });
  const api = {
    loadStreamServiceSettings: async () => settings,
    // YouTube's encoder says at what rate it wants pictures.
    onStreamStatus: (listener: (status: unknown) => void) => { queueMicrotask(() => listener({ state: 'connecting', outputId: 'youtube', frameRate: 30 })); return () => undefined; },
    startStreaming, stopStreaming, openExternal: vi.fn(),
    connectYouTubeAccount: vi.fn(async () => ({ channelId: 'channel', channelTitle: 'Example Church' })), listYouTubeBroadcasts: vi.fn(async () => []),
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
  return { api, result, goLive, startStreaming, stopStreaming, setActionError, mayControl };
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
  const { goLive, startStreaming, stopStreaming, setActionError } = setUp();
  await goLive();
  let ended!: () => void;
  stopStreaming.mockImplementationOnce(() => new Promise<undefined>((resolve) => { ended = () => resolve(undefined); }));
  // Seventeen pieces are more than the queue takes while the first is being written.
  const piece = { size: 1, arrayBuffer: () => new Promise(() => undefined) };
  await act(async () => { for (let count = 0; count < 17; count += 1) recorders[0]!.dispatchEvent(Object.assign(new Event('dataavailable'), { data: piece })); });
  await waitFor(() => expect(messages()).toHaveLength(1));
  await press('Retry');
  expect(setActionError).toHaveBeenCalledWith('The last stream is still ending. Retry in a moment.');
  expect(messages()).toHaveLength(1);
  await waitFor(() => expect(stopStreaming).toHaveBeenCalled(), { timeout: 7000 });
  await act(async () => { ended(); });
  await press('Retry');
  expect(startStreaming).toHaveBeenCalledTimes(2);
}, 10_000);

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
