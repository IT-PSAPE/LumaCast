// @vitest-environment jsdom
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { NDI_AUDIO_TRANSPORT_VERSION } from '@lumacast/protocol';

let workletCode = '';
class FakeBlob { constructor(parts: string[]) { workletCode = parts.join(''); } }
class FakeNode { connect() {} disconnect() {} }
class FakeWorklet extends FakeNode { port = { postMessage() {} }; }
class FakeContext {
  state = 'running';
  destination = {};
  audioWorklet = { addModule: async () => {} };
  createMediaStreamDestination() { return { stream: { getTracks: () => [] } }; }
}
interface Processor {
  port: { postMessage: ReturnType<typeof vi.fn>; onmessage: ((event: { data: unknown }) => void) | null };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}
type ProcessorClass = new (options: { processorOptions: { frameSamples: number; channels: number } }) => Processor;

function makePort() {
  return { postMessage: vi.fn(), close: vi.fn(), start: vi.fn(), onmessage: null as null | ((event: { data: unknown }) => void), onmessageerror: null as null | (() => void) };
}
afterEach(() => { vi.unstubAllGlobals(); });

it('mixes planar frames and switches between direct transport and fallback after handshake failures', async () => {
  vi.stubGlobal('Blob', FakeBlob);
  const OriginalURL = URL;
  vi.stubGlobal('URL', class extends OriginalURL {
    static createObjectURL() { return 'blob:worklet'; }
    static revokeObjectURL() {}
  });
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorklet);
  vi.stubGlobal('GainNode', FakeNode);
  vi.stubGlobal('AnalyserNode', FakeNode);
  const audio = await import('../../../apps/cast/renderer/runtime/ndi-audio-capture');
  (await audio.openProgramAudioFeed())?.close();

  const registration: { implementation?: ProcessorClass } = {};
  class BaseProcessor { port = { postMessage: vi.fn(), onmessage: null }; }
  runInNewContext(workletCode, {
    AudioWorkletProcessor: BaseProcessor, sampleRate: 48000,
    registerProcessor: (name: string, implementation: ProcessorClass) => {
      expect(name).toBe('ndi-audio-processor');
      registration.implementation = implementation;
    },
  });
  const Processor = registration.implementation;
  if (!Processor) throw new Error('Audio processor was not registered');
  const processor = new Processor({ processorOptions: { frameSamples: 3, channels: 2 } });
  const control = (data: unknown) => processor.port.onmessage?.({ data });
  const direct = makePort();
  control({ type: 'set-enabled-outputs', names: ['audience', 'stage', 'invalid'] });
  control({ type: 'attach-transport', name: 'audience', port: direct, id: 7 });
  expect(direct.postMessage).toHaveBeenCalledWith({ type: 'handshake', version: NDI_AUDIO_TRANSPORT_VERSION, name: 'audience' });
  direct.onmessage?.({ data: { type: 'ready', version: NDI_AUDIO_TRANSPORT_VERSION, name: 'audience' } });
  expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'transport-ready', name: 'audience', id: 7 });

  const output = new Float32Array([1, 1]);
  processor.process([[new Float32Array([1, 2])]], [[output]]);
  expect([...output]).toEqual([0, 0]);
  expect(processor.process([[new Float32Array([3])]], [[output]])).toBe(true);
  const frame = direct.postMessage.mock.lastCall?.[0] as { buffer: ArrayBuffer; type: string };
  expect(frame.type).toBe('audio');
  expect([...new Float32Array(frame.buffer)]).toEqual([1, 2, 3, 1, 2, 3]);
  const fallback = processor.port.postMessage.mock.lastCall?.[0] as { names: string[]; samples: ArrayBuffer };
  expect(fallback.names).toEqual(['stage']);
  expect([...new Float32Array(fallback.samples)]).toEqual([1, 2, 3, 1, 2, 3]);

  direct.postMessage.mockImplementation((message: { type: string }) => { if (message.type === 'audio') throw new Error('port closed'); });
  processor.process([[new Float32Array([4, 5, 6]), new Float32Array([7, 8, 9])]], []);
  expect(direct.close).toHaveBeenCalledOnce();
  expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'transport-fallback', name: 'audience', id: 7 });
  const recovered = processor.port.postMessage.mock.lastCall?.[0] as { names: string[]; samples: ArrayBuffer };
  expect(recovered.names).toEqual(['audience', 'stage']);
  expect([...new Float32Array(recovered.samples)]).toEqual([4, 5, 6, 7, 8, 9]);

  const invalid = makePort();
  control({ type: 'attach-transport', name: 'stage', port: invalid, id: 8 });
  invalid.onmessage?.({ data: { type: 'ready', version: -1, name: 'stage' } });
  expect(invalid.close).toHaveBeenCalledOnce();
  expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'transport-fallback', name: 'stage', id: 8 });
  const closing = makePort();
  control({ type: 'attach-transport', name: 'stage', port: closing, id: 9 });
  control({ type: 'set-enabled-outputs', names: [] });
  expect(closing.close).toHaveBeenCalledOnce();
  expect(processor.process([], [])).toBe(true);
});
