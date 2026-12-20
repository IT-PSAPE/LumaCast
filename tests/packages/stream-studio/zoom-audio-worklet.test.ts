import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

interface ZoomProcessor {
  port: { postMessage: ReturnType<typeof vi.fn>; onmessage: (event: { data: unknown }) => void };
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
}

it('captures stereo PCM while keeping its connected output silent', () => {
  let Processor: (new () => ZoomProcessor) | undefined;
  class BaseProcessor {
    port = { postMessage: vi.fn(), onmessage: () => {} };
  }
  const source = readFileSync(new URL('../../../packages/stream-studio/src/audio/zoom-audio-processor.js', import.meta.url), 'utf8');
  runInNewContext(source, {
    AudioWorkletProcessor: BaseProcessor, Int16Array,
    registerProcessor: (_name: string, implementation: new () => ZoomProcessor) => { Processor = implementation; },
  });
  if (!Processor) throw new Error('Processor was not registered.');
  const processor = new Processor();
  for (let quantum = 0; quantum < 8; quantum += 1) {
    const left = new Float32Array(128).fill(0.5);
    const right = new Float32Array(128).fill(-0.25);
    const output = [new Float32Array(128).fill(1), new Float32Array(128).fill(1)];
    expect(processor.process([[left, right]], [output])).toBe(true);
    expect(output.every((channel) => channel.every((sample) => sample === 0))).toBe(true);
  }
  const message = processor.port.postMessage.mock.calls[0]?.[0] as { data: ArrayBuffer; sampleRate: number; channels: number };
  expect(message.sampleRate).toBe(48000);
  expect(message.channels).toBe(2);
  expect(message.data.byteLength).toBe(3840);
  expect([...new Int16Array(message.data).slice(0, 4)]).toEqual([16384, -8192, 16384, -8192]);
});
