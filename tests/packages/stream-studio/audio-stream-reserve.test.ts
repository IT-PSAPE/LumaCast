import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AudioMixerEngine } from '../../../packages/stream-studio/src/audio/audio-mixer';

vi.mock('@sapphi-red/web-noise-suppressor', () => ({ RnnoiseWorkletNode: class {} }));
vi.mock('@sapphi-red/web-noise-suppressor/rnnoise.wasm?inline', () => ({ default: '' }));
vi.mock('@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?inline', () => ({ default: '' }));

const param = () => ({ value: 1, setTargetAtTime: vi.fn() });
const node = () => ({
  connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), stream: {},
  gain: param(), offset: param(), pan: param(), knee: param(), attack: param(), release: param(), threshold: param(), ratio: param(),
});

function setUp(state: AudioContextState) {
  const target = Object.assign(new EventTarget(), { state, currentTime: 0, destination: node() });
  const source = node();
  const context = new Proxy(target, {
    get(object, key) {
      if (key === 'createMediaStreamSource') return () => source;
      if (String(key).startsWith('create')) return node;
      const value: unknown = Reflect.get(object, key);
      return typeof value === 'function' ? value.bind(object) as unknown : value;
    },
  });
  const mixer = new AudioMixerEngine({ context: context as unknown as AudioContext });
  const stream = { getAudioTracks: () => [{}] } as unknown as MediaStream;
  return {
    mixer, source,
    add: () => mixer.add('microphone', stream, { volume: 1, muted: false, programActive: true }),
    input: () => source.connect.mock.calls[0]![0] as { gain: { value: number } },
    run: () => { target.state = 'running'; target.dispatchEvent(new Event('statechange')); },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('MediaStream', class {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reads a stream once, holds some of it back, then lets it be heard', async () => {
  const { add, source, input } = setUp('running');
  await add();
  expect(source.connect).toHaveBeenCalledOnce();
  expect(input().gain.value).toBe(0);
  await vi.advanceTimersByTimeAsync(60);
  expect(source.disconnect).toHaveBeenCalledOnce();
  expect(source.connect).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(40);
  expect(source.connect).toHaveBeenCalledTimes(2);
  expect(input().gain.value).toBe(1);
});

it('waits for an audio device that is still starting', async () => {
  const { add, run, source, input } = setUp('suspended');
  await add();
  await vi.advanceTimersByTimeAsync(1000);
  expect(source.disconnect).not.toHaveBeenCalled();
  run();
  await vi.advanceTimersByTimeAsync(100);
  expect(source.connect).toHaveBeenCalledTimes(2);
  expect(input().gain.value).toBe(1);
});

it('does not bring back a source that was removed in the meantime', async () => {
  const { add, mixer, source } = setUp('running');
  await add();
  await vi.advanceTimersByTimeAsync(80);
  mixer.remove('microphone');
  await vi.advanceTimersByTimeAsync(1000);
  expect(source.connect).toHaveBeenCalledOnce();
});
