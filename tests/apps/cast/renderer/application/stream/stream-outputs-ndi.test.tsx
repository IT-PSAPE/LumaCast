import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { createDefaultProject, type StreamNdiAPI } from '@lumacast/stream-model';
import { useNdi } from '../../../../../../packages/stream-studio/src/application/use-ndi';
import type { UseCaptureResult } from '../../../../../../packages/stream-studio/src/features/capture/use-capture';
import { useOutputChannelsStore } from '../../../../../../apps/cast/renderer/contexts/output-channels/output-channels-store';
import type { OutputChannel } from '../../../../../../apps/cast/renderer/contexts/output-channels/output-channels';
import { StreamOutputs } from '../../../../../../apps/cast/renderer/application/stream/stream-outputs';

const mocks = vi.hoisted(() => ({ ndi: undefined as unknown }));
vi.mock('@lumacast/stream-studio', () => ({
  useStreamStudio: () => ({ ready: true }),
  useWorkbenchContext: () => ({ features: { ndi: mocks.ndi } }),
  PreviewOutputCanvas: () => null,
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useNdi: () => ({ state: { outputConfigs: {
    audience: { senderName: 'First' }, 'aux-1': { senderName: 'Second' },
  } } }),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/output-channels', async () => {
  const { useOutputChannelsStore } = await import('../../../../../../apps/cast/renderer/contexts/output-channels/output-channels-store');
  const { isStreamInput } = await import('../../../../../../apps/cast/renderer/contexts/output-channels/output-channels');
  return { useOutputChannelsStore, isStreamInput, useDisplayOutput: vi.fn() };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

class AudioContextStub {
  destination = {};
  audioWorklet = { addModule: vi.fn(async () => {}) };
  createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {});
}
class AudioWorkletStub {
  port = { close: vi.fn(), onmessage: null };
  connect = vi.fn();
  disconnect = vi.fn();
}

const channels: OutputChannel[] = [
  { id: 'first', name: 'First', input: 'stream-program', hiddenLayers: [], destination: { kind: 'ndi', sender: 'audience' }, autoStart: true },
  { id: 'second', name: 'Second', input: 'stream-program', hiddenLayers: [], destination: { kind: 'ndi', sender: 'aux-1' }, autoStart: true },
];
const original = useOutputChannelsStore.getState();

function setup(active: string[], strict = false, configure?: (api: StreamNdiAPI) => void) {
  const api: StreamNdiAPI = {
    discover: vi.fn(), startReceive: vi.fn(), readFrame: vi.fn(), stopReceive: vi.fn(),
    startSend: vi.fn(async () => 'send'), sendVideo: vi.fn(async () => {}),
    sendAudio: vi.fn(async () => {}), stopSend: vi.fn(async () => {}),
  };
  configure?.(api);
  const options = {
    api, sources: [], activeIds: new Set<string>(), project: createDefaultProject(),
    programCanvas: { current: document.createElement('canvas') }, onError: vi.fn(),
    capture: { ensureMixer: () => ({ destinationFor: () => ({ stream: {} }) }) } as unknown as UseCaptureResult,
  };
  useOutputChannelsStore.setState({ channels, activeIds: new Set(active), reports: {}, launching: false });
  function Harness() {
    const ndi = useNdi(options);
    mocks.ndi = ndi;
    return <>
      <button onClick={() => void ndi.startSending('Stream control', 1)}>Start control</button>
      <button onClick={() => void ndi.stopSending()}>Stop control</button>
      <StreamOutputs />
    </>;
  }
  render(strict ? <StrictMode><Harness /></StrictMode> : <Harness />);
  return api;
}

beforeEach(() => {
  vi.stubGlobal('AudioContext', AudioContextStub);
  vi.stubGlobal('AudioWorkletNode', AudioWorkletStub);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(16) }),
  } as never);
});
afterEach(() => {
  cleanup();
  useOutputChannelsStore.setState(original, true);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('Stream NDI output ownership', () => {
  it('starts one auto-start route, never stops it when the conflict is removed, and retries when it is released', async () => {
    const api = setup(['first', 'second']);
    await waitFor(() => expect(useOutputChannelsStore.getState().reports.first).toEqual({ kind: 'live' }));
    expect(api.startSend).toHaveBeenCalledTimes(1);
    expect(useOutputChannelsStore.getState().reports.second).toMatchObject({ kind: 'unavailable' });
    act(() => useOutputChannelsStore.setState({ activeIds: new Set(['first']) }));
    expect(api.stopSend).not.toHaveBeenCalled();

    act(() => useOutputChannelsStore.setState({ activeIds: new Set(['first', 'second']) }));
    expect(useOutputChannelsStore.getState().reports.second).toMatchObject({ kind: 'unavailable' });
    const stopped = deferred<void>();
    vi.mocked(api.stopSend).mockReturnValueOnce(stopped.promise);
    act(() => useOutputChannelsStore.setState({ activeIds: new Set(['second']) }));
    expect(useOutputChannelsStore.getState().reports.second).toMatchObject({ kind: 'unavailable' });
    expect(api.startSend).toHaveBeenCalledTimes(1);
    await act(async () => { stopped.resolve(); await stopped.promise; });
    await waitFor(() => expect(useOutputChannelsStore.getState().reports.second).toEqual({ kind: 'live' }));
    expect(api.startSend).toHaveBeenCalledTimes(2);
    expect(api.startSend).toHaveBeenLastCalledWith(expect.objectContaining({ senderName: 'Second' }));
  });

  it('keeps the Stream control and manual route independent', async () => {
    const api = setup([]);
    fireEvent.click(screen.getByRole('button', { name: 'Start control' }));
    await waitFor(() => expect(api.sendVideo).toHaveBeenCalled());
    act(() => useOutputChannelsStore.setState({ activeIds: new Set(['first']) }));
    expect(useOutputChannelsStore.getState().reports.first).toMatchObject({ kind: 'unavailable' });
    expect(api.startSend).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Stop control' }));
    await waitFor(() => expect(useOutputChannelsStore.getState().reports.first).toEqual({ kind: 'live' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop control' }));
    expect(api.stopSend).toHaveBeenCalledTimes(1);
    expect(useOutputChannelsStore.getState().reports.first).toEqual({ kind: 'live' });
  });

  it('waits for a removed route’s pending start and stop before giving the sender to another route', async () => {
    const api = setup([]);
    const started = deferred<string>();
    const stopped = deferred<void>();
    vi.mocked(api.startSend).mockReturnValueOnce(started.promise);
    vi.mocked(api.stopSend).mockReturnValueOnce(stopped.promise);
    act(() => useOutputChannelsStore.setState({ activeIds: new Set(['first', 'second']) }));
    act(() => useOutputChannelsStore.setState({ activeIds: new Set(['second']) }));
    expect(api.startSend).toHaveBeenCalledTimes(1);
    expect(api.stopSend).not.toHaveBeenCalled();
    await act(async () => { started.resolve('first-send'); await started.promise; });
    expect(api.stopSend).toHaveBeenCalledWith('first-send');
    expect(api.startSend).toHaveBeenCalledTimes(1);
    await act(async () => { stopped.resolve(); await stopped.promise; });
    await waitFor(() => expect(useOutputChannelsStore.getState().reports.second).toEqual({ kind: 'live' }));
    expect(api.startSend).toHaveBeenCalledTimes(2);
    expect(useOutputChannelsStore.getState().reports.first).toBeUndefined();
  });

  it('recovers the reservation after StrictMode replays effects', async () => {
    const api = setup(['first', 'second'], true);
    await waitFor(() => expect(useOutputChannelsStore.getState().reports.first).toEqual({ kind: 'live' }));
    expect(useOutputChannelsStore.getState().reports.second).toMatchObject({ kind: 'unavailable' });
    expect(api.startSend).toHaveBeenCalledTimes(2);
    expect(api.stopSend).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed route unavailable without repeatedly starting it', async () => {
    const api = setup([]);
    vi.mocked(api.startSend).mockRejectedValueOnce(new Error('Runtime unavailable'));
    act(() => useOutputChannelsStore.setState({ activeIds: new Set(['first']) }));
    await waitFor(() => expect(useOutputChannelsStore.getState().reports.first).toMatchObject({ kind: 'unavailable', message: expect.stringContaining('Runtime unavailable') }));
    expect(api.startSend).toHaveBeenCalledTimes(1);
    act(() => useOutputChannelsStore.setState({ activeIds: new Set() }));
    act(() => useOutputChannelsStore.setState({ activeIds: new Set(['first']) }));
    await waitFor(() => expect(useOutputChannelsStore.getState().reports.first).toEqual({ kind: 'live' }));
    expect(api.startSend).toHaveBeenCalledTimes(2);
  });

  it('lets a waiting route acquire the sender after an immediate start failure', async () => {
    const api = setup(['first', 'second'], false, (sender) => {
      vi.mocked(sender.startSend).mockRejectedValueOnce(new Error('First route failed'));
    });
    await waitFor(() => expect(useOutputChannelsStore.getState().reports.second).toEqual({ kind: 'live' }));
    expect(api.startSend).toHaveBeenCalledTimes(2);
    expect(useOutputChannelsStore.getState().reports.first).toMatchObject({ kind: 'unavailable' });
  });

  it('does not repeatedly retry two routes that both fail', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const api = setup(['first', 'second'], false, (sender) => {
      vi.mocked(sender.startSend).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    });
    await act(async () => { first.reject(new Error('First failed')); await first.promise.catch(() => undefined); });
    await waitFor(() => expect(api.startSend).toHaveBeenCalledTimes(2));
    await act(async () => { second.reject(new Error('Second failed')); await second.promise.catch(() => undefined); });
    await waitFor(() => expect(useOutputChannelsStore.getState().reports.second).toMatchObject({ kind: 'unavailable' }));
    expect(api.startSend).toHaveBeenCalledTimes(2);
    expect(useOutputChannelsStore.getState().reports.first).toMatchObject({ kind: 'unavailable' });
  });
});
