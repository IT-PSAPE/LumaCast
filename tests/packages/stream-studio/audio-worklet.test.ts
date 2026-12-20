import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

interface Processor {
  port: { postMessage: ReturnType<typeof vi.fn>; onmessage: (event: { data: unknown }) => void; close: ReturnType<typeof vi.fn> };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

function loadProcessor(file: string, options = {}) {
  let ProcessorClass: (new (options: object) => Processor) | undefined;
  class BaseProcessor {
    port = { postMessage: vi.fn(), onmessage: () => {}, close: vi.fn() };
  }
  const code = readFileSync(new URL(`../../../packages/stream-studio/src/audio/${file}`, import.meta.url), 'utf8');
  runInNewContext(code, {
    AudioWorkletProcessor: BaseProcessor,
    ArrayBuffer,
    Float32Array,
    sampleRate: 48000,
    registerProcessor: (_name: string, implementation: new (options: object) => Processor) => { ProcessorClass = implementation; },
  });
  if (!ProcessorClass) throw new Error('Processor was not registered.');
  return new ProcessorClass(options);
}

function packet(processor: Processor, sequence: number, frames = 960, left = 0.5, right = -0.25) {
  const samples = new Float32Array(frames * 2);
  for (let index = 0; index < frames; index += 1) {
    samples[index * 2] = left;
    samples[index * 2 + 1] = right;
  }
  processor.port.onmessage({ data: { type: 'pcm', sequence, buffer: samples.buffer } });
}

function render(processor: Processor) {
  const left = new Float32Array(128);
  const right = new Float32Array(128);
  expect(processor.process([], [[left, right]])).toBe(true);
  return { left, right };
}

it('starts application audio immediately and acknowledges only completed packets', () => {
  const processor = loadProcessor('application-audio-input-processor.js');
  packet(processor, 1);
  const { left, right } = render(processor);
  expect([...left]).toEqual(Array(128).fill(0.5));
  expect([...right]).toEqual(Array(128).fill(-0.25));
  expect(processor.port.postMessage).toHaveBeenCalledTimes(1);
  expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'ready' });
  for (let index = 0; index < 7; index += 1) render(processor);
  expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'consumed', sequence: 1 });
});

it('ramps down on starvation and resumes with bounded headroom', () => {
  const processor = loadProcessor('application-audio-input-processor.js');
  packet(processor, 1, 128);
  render(processor);
  const gap = render(processor);
  expect(gap.left[0]).toBe(0.5);
  expect(gap.left[63]).toBeCloseTo(0.5 / 64);
  expect(gap.left[64]).toBe(0);
  packet(processor, 2);
  expect([...render(processor).left]).toEqual(Array(128).fill(0));
  expect(processor.port.postMessage).not.toHaveBeenCalledWith({ type: 'consumed', sequence: 2 });
  packet(processor, 3);
  const resumed = render(processor);
  expect(resumed.left[0]).toBeCloseTo(0.5 / 64);
  expect(resumed.left[63]).toBe(0.5);
  expect(resumed.right[63]).toBe(-0.25);
  for (let index = 0; index < 15; index += 1) render(processor);
  expect(processor.port.postMessage.mock.calls.map(([message]) => message)).toEqual([
    { type: 'ready' }, { type: 'consumed', sequence: 1 },
    { type: 'consumed', sequence: 2 }, { type: 'consumed', sequence: 3 },
  ]);
});

it('releases credit for a full window of short packets and rejects invalid input', () => {
  const processor = loadProcessor('application-audio-input-processor.js');
  packet(processor, 1, 128);
  render(processor);
  render(processor);
  for (let sequence = 2; sequence <= 6; sequence += 1) packet(processor, sequence, 8);
  expect(render(processor).left[39]).toBeGreaterThan(0);
  for (let sequence = 2; sequence <= 6; sequence += 1) {
    expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'consumed', sequence });
  }
  packet(processor, 8);
  expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'error' });
  expect(processor.process([], [[new Float32Array(128), new Float32Array(128)]])).toBe(false);
});

it('plays a lone short recovery packet without waiting indefinitely', () => {
  const processor = loadProcessor('application-audio-input-processor.js');
  packet(processor, 1, 128);
  render(processor);
  render(processor);
  packet(processor, 2, 128);
  for (let index = 0; index < 9; index += 1) render(processor);
  expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'consumed', sequence: 2 });
});

it('avoids repeated silent gaps after jittered packet delivery', () => {
  const processor = loadProcessor('application-audio-input-processor.js');
  const arrivalsMs = [0, 20, 50, 70, 85, 115, 135, 150, 175, 195, 215, 235, 255, 275, 295, 315, 335, 355, 375];
  let next = 0;
  let silenceRuns = 0;
  let wasSilent = false;
  for (let frame = 0; frame < 395 * 48; frame += 128) {
    while (next < arrivalsMs.length && arrivalsMs[next]! * 48 <= frame) {
      packet(processor, ++next);
    }
    const { left } = render(processor);
    for (const sample of left) {
      const silent = sample === 0;
      if (silent && !wasSilent) silenceRuns += 1;
      wasSilent = silent;
    }
  }
  expect(silenceRuns).toBe(1);
  for (let index = 0; index < 8; index += 1) render(processor);
  expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'consumed', sequence: arrivalsMs.length });
});

it('passes disabled filters through and ramps gate and expander changes', () => {
  const processor = loadProcessor('audio-filters-processor.js');
  const input = [Float32Array.from({ length: 128 }, (_, index) => index / 128), new Float32Array(128).fill(-0.5)];
  const output = [new Float32Array(128), new Float32Array(128)];
  processor.process([input], [output]);
  expect(output).toEqual(input);

  processor.port.onmessage({ data: { enabled: true, openThresholdDb: -20, closeThresholdDb: -25, holdMs: 0, releaseMs: 1, attackMs: 1 } });
  const quiet = [new Float32Array(128).fill(0.001)];
  const mono = [new Float32Array(128)];
  for (let index = 0; index < 5; index += 1) processor.process([quiet], [mono]);
  expect(mono[0]![127]).toBeLessThan(0.00001);
  processor.process([[new Float32Array(128).fill(0.5)]], [mono]);
  expect(mono[0]![127]).toBeGreaterThan(0.4);

  processor.port.onmessage({ data: { enabled: false, expanderEnabled: true, expanderThresholdDb: -20,
    expanderRatio: 3, expanderAttackMs: 1, expanderReleaseMs: 1 } });
  for (let index = 0; index < 5; index += 1) processor.process([quiet], [mono]);
  expect(mono[0]![127]).toBeLessThan(0.00001);
  processor.port.onmessage({ data: { expanderEnabled: false } });
  for (let index = 0; index < 10; index += 1) processor.process([quiet], [mono]);
  expect(mono[0]![127]).toBeCloseTo(0.001, 6);
});
