import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject } from '@lumacast/stream-model';
import { publishCanvasFrame } from '../../../packages/stream-studio/src/canvas/canvas-frames';
import { buildStreamOutputSettings } from '../../../packages/stream-studio/src/features/streaming/output-status';
import { createEncodedProgramRecorder, findProgramEncoder } from '../../../packages/stream-studio/src/output/encoded-program-recorder';
import { MediaBacklogError } from '../../../packages/stream-studio/src/output/media-chunk-queue';
import { countMissedFrames } from '../../../packages/stream-studio/src/output/program-video-capture';

const FRAME = 1000 / 30;
const config = { codec: 'avc1.640028', width: 1920, height: 1080, framerate: 30, bitrate: 6_000_000 } satisfies VideoEncoderConfig;
let encoders: FakeEncoder[] = [];
let open = 0;

class FakeFrame {
  timestamp: number;
  constructor(_source: unknown, init: { timestamp: number }) { this.timestamp = init.timestamp; open += 1; }
  close() { open -= 1; }
}
class FakeEncoder {
  static supports: (config: VideoEncoderConfig) => boolean = () => true;
  static isConfigSupported = async (candidate: VideoEncoderConfig) => ({ supported: FakeEncoder.supports(candidate) });
  state = 'configured';
  encodeQueueSize = 0;
  /** Encodes at once, unless it is stuck. */
  stuck = false;
  frames: { slot: number; key: boolean }[] = [];
  constructor(readonly init: VideoEncoderInit) { encoders.push(this); }
  configure() {}
  encode(frame: FakeFrame, { keyFrame }: { keyFrame: boolean }) {
    this.frames.push({ slot: Math.round(frame.timestamp * 30 / 1e6), key: keyFrame });
    if (this.stuck) return;
    this.init.output({ byteLength: 1, type: keyFrame ? 'key' : 'delta', timestamp: frame.timestamp, copyTo: () => undefined } as unknown as EncodedVideoChunk,
      { decoderConfig: { codec: config.codec, description: new Uint8Array([1]) } });
  }
  flush = async () => undefined;
  close() { this.state = 'closed'; }
}

beforeEach(() => {
  vi.useFakeTimers();
  encoders = [];
  open = 0;
  FakeEncoder.supports = () => true;
  vi.stubGlobal('VideoEncoder', FakeEncoder);
  vi.stubGlobal('VideoFrame', FakeFrame);
  vi.stubGlobal('MediaStreamTrackProcessor', class {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function record() {
  const canvas = { width: 1920, height: 1080 } as HTMLCanvasElement;
  const recorder = createEncodedProgramRecorder(canvas, null, config, 2);
  const pieces: Blob[] = [];
  const errors: unknown[] = [];
  const stopped = vi.fn();
  recorder.addEventListener('dataavailable', (event) => pieces.push((event as BlobEvent).data));
  recorder.addEventListener('error', (event) => errors.push((event as ErrorEvent).error));
  recorder.addEventListener('stop', stopped);
  recorder.start(500);
  const paint = (afterMs = FRAME, missed = 0) => { vi.advanceTimersByTime(afterMs); publishCanvasFrame(canvas, undefined, 30, missed); };
  return { canvas, recorder, pieces, errors, stopped, paint, encoder: encoders[0]! };
}

it('gives every picture its own evenly spaced slot, however unevenly it was painted', () => {
  const { encoder, paint } = record();
  paint(0);
  for (let index = 0; index < 200; index += 1) paint(index % 2 ? FRAME + 12 : FRAME - 12);
  expect(encoder.frames.map(({ slot }) => slot)).toEqual(Array.from({ length: 201 }, (_, index) => index));
  expect(encoder.frames.filter(({ key }) => key).map(({ slot }) => slot)).toEqual([0, 60, 120, 180]);
});

it('repeats the last picture for those the programme missed, and counts them', () => {
  const { canvas, encoder, paint } = record();
  paint(0); paint(); paint(FRAME * 4, 3); paint();
  expect(encoder.frames.map(({ slot }) => slot)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(countMissedFrames(canvas, 'stream')).toBe(3);
});

it('waits for a busy encoder before it leaves anything out, and says so when that does not help', () => {
  const { canvas, encoder, errors, paint } = record();
  paint(0);
  encoder.encodeQueueSize = 15;
  paint();
  expect(encoder.frames).toHaveLength(2);
  encoder.encodeQueueSize = 16;
  for (let index = 0; index < 80; index += 1) paint();
  expect(countMissedFrames(canvas, 'stream')).toBe(80);
  expect(errors).toEqual([]);
  for (let index = 0; index < 20; index += 1) paint();
  expect(errors).toEqual([expect.any(MediaBacklogError)]);
  expect(encoder.state).toBe('closed');
  expect(open).toBe(0);
});

it('gives up an encoder that takes pictures and delivers nothing', () => {
  const { encoder, errors, paint } = record();
  paint(0);
  encoder.stuck = true;
  // Its queue is full long before that, which must not pass for an overload.
  for (let index = 0; index < 100; index += 1) { encoder.encodeQueueSize = Math.min(16, encoder.frames.length); paint(); }
  expect(errors).toHaveLength(1);
  expect(errors[0]).not.toBeInstanceOf(MediaBacklogError);
});

it('gives hardware time to start, however full its queue is', () => {
  const { encoder, errors, paint } = record();
  encoder.stuck = true;
  const wait = (frames: number) => { for (let index = 0; index < frames; index += 1) { encoder.encodeQueueSize = Math.min(16, encoder.frames.length); paint(); } };
  wait(150);
  expect(errors).toEqual([]);
  wait(60);
  expect(errors).toHaveLength(1);
  expect(errors[0]).not.toBeInstanceOf(MediaBacklogError);
});

it('keeps an encoder that holds a picture back until the next one, whatever pause lies between', () => {
  const { encoder, errors, paint } = record();
  paint(0);
  encoder.stuck = true;
  paint();
  paint(6_000);
  expect(errors).toEqual([]);
  expect(encoder.frames.length).toBeGreaterThan(2);
});

it('fails rather than pass on pictures in another order', () => {
  const { encoder, errors, paint } = record();
  paint(0); paint(); paint();
  encoder.init.output({ byteLength: 1, type: 'delta', timestamp: 33_333, copyTo: () => undefined } as unknown as EncodedVideoChunk);
  expect(errors).toHaveLength(1);
});

it('ends without a word when it is abandoned', async () => {
  const { recorder, encoder, pieces, stopped, errors, paint } = record();
  paint(0); paint();
  recorder.abandon!();
  recorder.stop();
  await vi.advanceTimersByTimeAsync(3_000);
  expect([encoder.state, pieces.length, stopped.mock.calls.length, errors.length, open]).toEqual(['closed', 0, 0, 0, 0]);
});

it('places sound by the quickest that came where it has a clock of its own', async () => {
  let hear!: (sound: unknown) => void;
  const waiting: unknown[] = [];
  vi.stubGlobal('MediaStreamTrackProcessor', class {
    readable = { getReader: () => ({ read: () => waiting.length ? Promise.resolve({ done: false, value: waiting.shift() }) : new Promise((resolve) => { hear = (value) => resolve({ done: false, value }); }), cancel: async () => undefined }) };
  });
  const canvas = { width: 1920, height: 1080 } as HTMLCanvasElement;
  const recorder = createEncodedProgramRecorder(canvas, {} as MediaStreamTrack, config, 2);
  const pieces: Blob[] = [];
  recorder.addEventListener('dataavailable', (event) => pieces.push((event as BlobEvent).data));
  recorder.start(0);
  publishCanvasFrame(canvas, undefined, 30, 0);
  const start = performance.now();
  const sound = (at: number) => ({ timestamp: (at + 1e7) * 1000, sampleRate: 48_000, numberOfFrames: 1, numberOfChannels: 2, copyTo: () => undefined, close: () => undefined });
  // The first is heard 400 ms late, the next at once.
  await vi.advanceTimersByTimeAsync(400); hear(sound(0));
  await vi.advanceTimersByTimeAsync(200); hear(sound(600));
  await vi.advanceTimersByTimeAsync(0);
  expect(performance.now() - start).toBe(600);
  // The cluster's own time.
  expect(Buffer.from(await pieces.at(-1)!.arrayBuffer()).readUIntBE(21, 2)).toBe(600);
  recorder.abandon!();
});

it('delivers in pieces, the rest at the end, and leaves nothing open', async () => {
  const { canvas, recorder, pieces, stopped, paint } = record();
  for (let index = 0; index < 40; index += 1) paint();
  expect(pieces).toHaveLength(2);
  expect(Buffer.from(await pieces[0]!.arrayBuffer()).readUInt32BE()).toBe(0x1a45dfa3);
  expect(Buffer.from(await pieces[1]!.arrayBuffer()).readUInt32BE()).toBe(0x1f43b675);
  recorder.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(pieces).toHaveLength(3);
  expect(stopped).toHaveBeenCalledOnce();
  expect(open).toBe(0);
  expect(countMissedFrames(canvas, 'stream')).toBeUndefined();
});

it('uses hardware where the settings ask for it and there is some, and the best profile there is', async () => {
  const settings = { ...buildStreamOutputSettings(createDefaultProject('win32').output), encoder: 'h264_mf' as const, rateControl: 'cbr' as const, hardwareEncoding: true, width: 1920, height: 1080, frameRate: 60 };
  expect(await findProgramEncoder(settings)).toMatchObject({ codec: 'avc1.64002a', hardwareAcceleration: 'prefer-hardware', bitrateMode: 'constant', bitrate: settings.videoBitrateKbps * 1000 });
  FakeEncoder.supports = ({ codec, hardwareAcceleration }) => hardwareAcceleration === 'prefer-software' && codec.startsWith('avc1.42');
  expect(await findProgramEncoder(settings)).toMatchObject({ codec: 'avc1.42e02a', hardwareAcceleration: 'prefer-software' });
  // Only the media engine has these.
  expect(await findProgramEncoder({ ...settings, encoder: 'h264_nvenc' })).toBeNull();
  expect(await findProgramEncoder({ ...settings, rateControl: 'quality' })).toBeNull();
  FakeEncoder.supports = () => false;
  expect(await findProgramEncoder(settings)).toBeNull();
});
