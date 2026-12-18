// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { NDI_AUDIO_TRANSPORT_VERSION, NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE } from '@lumacast/protocol';
import { openProgramAudioFeed, setNdiAudioEnabledOutputs } from '../../../apps/cast/renderer/runtime/ndi-audio-capture';

const api = vi.hoisted(() => ({ requestNdiAudioTransport: vi.fn(), sendNdiAudio: vi.fn() }));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({ castApi: api }));

class FakeNode {
  connect = vi.fn();
  disconnect = vi.fn();
}

class FakeAudioContext {
  state = 'running';
  destination = {};
  audioWorklet = { addModule: vi.fn(async () => {}) };
  createMediaStreamDestination() { return { stream: { getTracks: () => [] } }; }
}

type WorkletMessage = { type: string; name?: string; id?: number };
class FakeWorklet extends FakeNode {
  static latest: FakeWorklet;
  port = {
    postMessage: vi.fn<(message: WorkletMessage, transfer?: unknown[]) => void>(),
    onmessage: null as null | ((event: { data: unknown }) => void),
  };
  constructor() { super(); FakeWorklet.latest = this; }
}

function announcePort(): void {
  const event = new MessageEvent('message');
  Object.defineProperties(event, {
    source: { value: window },
    origin: { value: window.location.origin },
    data: { value: { type: NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE, version: NDI_AUDIO_TRANSPORT_VERSION, name: 'audience' } },
    ports: { value: [{ close: vi.fn() }] },
  });
  window.dispatchEvent(event);
}

afterEach(() => {
  setNdiAudioEnabledOutputs(new Set());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('reconnects direct audio after a host restart and ignores stale worklet acknowledgements', async () => {
  vi.useFakeTimers();
  const OriginalURL = URL;
  vi.stubGlobal('URL', class extends OriginalURL {
    static createObjectURL() { return 'blob:audio-worklet'; }
    static revokeObjectURL() {}
  });
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorklet);
  vi.stubGlobal('GainNode', FakeNode);
  vi.stubGlobal('AnalyserNode', FakeNode);

  setNdiAudioEnabledOutputs(new Set(['audience']));
  const feed = await openProgramAudioFeed();
  expect(feed).not.toBeNull();
  const worklet = FakeWorklet.latest.port;
  expect(api.requestNdiAudioTransport).toHaveBeenCalledTimes(1);
  announcePort();
  const firstId = worklet.postMessage.mock.lastCall?.[0].id;
  expect(firstId).toBeDefined();
  worklet.onmessage?.({ data: { type: 'transport-ready', name: 'audience', id: firstId } });

  // This is the gate's cleanup and reapplication when hostGeneration changes.
  setNdiAudioEnabledOutputs(new Set());
  setNdiAudioEnabledOutputs(new Set(['audience']));
  expect(api.requestNdiAudioTransport).toHaveBeenCalledTimes(2);
  announcePort();
  const secondId = worklet.postMessage.mock.lastCall?.[0].id;
  expect(secondId).not.toBe(firstId);
  worklet.onmessage?.({ data: { type: 'transport-ready', name: 'audience', id: firstId } });
  const audio = { type: 'fallback-audio', names: ['audience'], samples: new ArrayBuffer(8), sampleRate: 48000, channels: 2, samplesPerChannel: 1 };
  worklet.onmessage?.({ data: audio });
  expect(api.sendNdiAudio).toHaveBeenCalledTimes(1);
  worklet.onmessage?.({ data: { type: 'transport-ready', name: 'audience', id: secondId } });
  worklet.onmessage?.({ data: { type: 'transport-fallback', name: 'audience', id: firstId } });
  worklet.onmessage?.({ data: audio });
  expect(api.sendNdiAudio).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2000);
  expect(api.requestNdiAudioTransport).toHaveBeenCalledTimes(2);
  feed?.close();
});
