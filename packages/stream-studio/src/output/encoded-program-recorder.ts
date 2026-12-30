import type { StreamOutputSettings } from '@lumacast/stream-model';
import { subscribeToCanvasFrames } from '../canvas/canvas-frames';
import { matroskaCluster, matroskaHeader, type MatroskaBlock } from './matroska-writer';
import { MediaBacklogError } from './media-chunk-queue';
import { createOutputSlots } from './output-slots';
import { countCaptureMisses } from './program-video-capture';

interface ProcessorConstructor {
  new (options: { track: MediaStreamTrack; maxBufferSize: number }): { readable: ReadableStream<AudioData> };
}

/** The part of MediaRecorder that a stream uses. */
export interface ProgramRecorder extends EventTarget {
  readonly state: string;
  start(timeslice: number): void;
  stop(): void;
  /** Ends at once, without what is still being encoded and without a word. */
  abandon?(): void;
}

/** H.264 High, Main and Baseline: the better ones compress more. */
const PROFILES = ['6400', '4d00', '42e0'];
/** Frames that wait for a busy encoder. More would only delay the moment it is noticed. */
const MAX_WAITING_FRAMES = 16;
/** An encoder this far behind for this long does not catch up. */
const OVERLOADED_MS = 3_000;
/** This many frames waiting and none coming back for this long mean that the encoder is stuck. It is noticed before an overload. */
const STUCK_MS = 2_500;
const STUCK_FRAMES = 8;
/** Hardware may take its time to start. */
const FIRST_PICTURE_MS = 6_000;
/** After a pause this long, what the encoder did before it says nothing. */
const PAUSE_MS = 1_000;
/** How far a frame may be from the slot after the last one and still take it, in frames. */
const SLOT_TOLERANCE = 0.8;
/** Covers a renderer that is busy for about two seconds. */
const MAX_WAITING_SOUNDS = 200;
const SOUND_RATE = 48_000;
/** Longer than any delay between hearing a sound and handling it, so the two do not count time from the same moment. */
const OTHER_CLOCK_MS = 1_000;
const FLUSH_MS = 2_000;

/** The lowest H.264 level that fits, as it is written in a codec string. */
function h264Level({ width, height, frameRate }: StreamOutputSettings): string {
  const macroblocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const perSecond = macroblocks * frameRate;
  const levels: [string, number, number][] = [['1f', 3_600, 108_000], ['28', 8_192, 245_760], ['2a', 8_704, 522_240], ['33', 36_864, 983_040], ['34', 36_864, 2_073_600]];
  return levels.find(([, size, rate]) => macroblocks <= size && perSecond <= rate)?.[0] ?? '3e';
}

/**
 * How this system can encode the programme for the service directly, or null when it cannot do what the settings ask
 * for. Someone who chose a particular maker's encoder gets that one, which only the media engine offers.
 */
export async function findProgramEncoder(settings: StreamOutputSettings): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder !== 'function' || !('MediaStreamTrackProcessor' in globalThis)) return null;
  if (settings.encoder !== 'h264_mf' && settings.encoder !== 'h264_videotoolbox' && settings.encoder !== 'libopenh264') return null;
  if (settings.rateControl === 'quality') return null;
  const wanted: HardwareAcceleration[] = settings.encoder !== 'libopenh264' && settings.hardwareEncoding ? ['prefer-hardware', 'prefer-software'] : ['prefer-software'];
  for (const hardwareAcceleration of wanted) for (const profile of PROFILES) {
    const config: VideoEncoderConfig = {
      codec: `avc1.${profile}${h264Level(settings)}`, width: settings.width, height: settings.height, framerate: settings.frameRate,
      bitrate: settings.videoBitrateKbps * 1000, bitrateMode: settings.rateControl === 'cbr' ? 'constant' : 'variable',
      // The other mode may leave out frames to be quicker.
      hardwareAcceleration, latencyMode: 'quality', avc: { format: 'avc' },
    };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; }
    catch { /* An unknown setting, so not this one. */ }
  }
  return null;
}

function toPcm(sound: AudioData): Uint8Array {
  const samples = new Int16Array(sound.numberOfFrames * 2);
  const plane = new Float32Array(sound.numberOfFrames);
  for (let channel = 0; channel < 2; channel += 1) {
    if (channel < sound.numberOfChannels) sound.copyTo(plane, { planeIndex: channel, format: 'f32-planar' });
    for (let index = 0; index < plane.length; index += 1) samples[index * 2 + channel] = Math.max(-1, Math.min(1, plane[index]!)) * 0x7fff;
  }
  return new Uint8Array(samples.buffer);
}

/**
 * Encodes the finished programme once, for the service itself. A MediaRecorder's video has to be decoded and encoded
 * again to get the bitrate and keyframes a service wants, which costs a busy computer frames. Every frame has its own
 * evenly spaced slot, and one the programme missed repeats the last.
 */
export function createEncodedProgramRecorder(canvas: HTMLCanvasElement, sound: MediaStreamTrack | null, config: VideoEncoderConfig, keyframeSeconds: number): ProgramRecorder {
  const events = new EventTarget() as EventTarget & { state: string } & Pick<ProgramRecorder, 'start' | 'stop' | 'abandon'>;
  const frameRate = config.framerate!;
  const { counters, release } = countCaptureMisses(canvas, 'stream');
  const slots = createOutputSlots(frameRate);
  let encoder: VideoEncoder | undefined;
  let unsubscribe: (() => void) | undefined;
  let hearing: ReadableStreamDefaultReader<AudioData> | undefined;
  let scaled: OffscreenCanvas | undefined;
  let pieceMs = 0;
  let pieceSince = 0;
  let blocks: MatroskaBlock[] = [];
  let header: Uint8Array<ArrayBuffer> | null = null;
  let described = false;
  /** When the first frame was taken, on the clock of `performance.now()`. */
  let origin: number | null = null;
  let last: { frame: VideoFrame; slot: number } | null = null;
  let keyAt = -Infinity;
  let encoded = 0;
  let taken = 0;
  let paintedAt = -Infinity;
  /** The newest picture that came back. Any other order could not be copied. */
  let deliveredUntil = -Infinity;
  let waitingSince: number | null = null;
  let fullSince: number | null = null;

  const letGo = () => {
    events.state = 'inactive';
    unsubscribe?.();
    void hearing?.cancel().catch(() => undefined);
    last?.frame.close();
    last = null;
    release();
  };
  const abandon = () => {
    if (events.state !== 'recording') return;
    letGo();
    if (encoder?.state !== 'closed') encoder?.close();
  };
  const fail = (error: unknown) => {
    if (events.state !== 'recording') return;
    abandon();
    events.dispatchEvent(Object.assign(new Event('error'), { error }));
  };
  const deliver = () => {
    pieceSince = performance.now();
    if (blocks.length === 0 || !described) return;
    const pieces = header ? [header, matroskaCluster(blocks)] : [matroskaCluster(blocks)];
    header = null;
    blocks = [];
    events.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(pieces) }));
  };
  const add = (block: MatroskaBlock) => {
    blocks.push(block);
    if (performance.now() - pieceSince >= pieceMs) deliver();
  };
  const receive = (chunk: EncodedVideoChunk, metadata?: EncodedVideoChunkMetadata) => {
    if (chunk.timestamp <= deliveredUntil) { fail(new Error('The video encoder changes the order of the pictures.')); return; }
    deliveredUntil = chunk.timestamp;
    encoded += 1;
    waitingSince = encoded < taken ? performance.now() : null;
    const description = metadata?.decoderConfig?.description;
    if (description && !described) {
      const bytes = ArrayBuffer.isView(description) ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength) : new Uint8Array(description);
      header = matroskaHeader({ width: config.width, height: config.height, frameRate, description: bytes }, sound && { sampleRate: SOUND_RATE, channels: 2 });
      described = true;
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    add({ track: 'video', at: chunk.timestamp / 1000, key: chunk.type === 'key', data });
  };
  const encode = (frame: VideoFrame, slot: number) => {
    const keyFrame = slot - keyAt >= Math.round(frameRate * keyframeSeconds);
    if (keyFrame) keyAt = slot;
    taken += 1;
    waitingSince ??= performance.now();
    encoder!.encode(frame, { keyFrame });
  };
  const picture = (): CanvasImageSource => {
    if (canvas.width === config.width && canvas.height === config.height) return canvas;
    scaled ??= new OffscreenCanvas(config.width, config.height);
    const context = scaled.getContext('2d', { alpha: false })!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(canvas, 0, 0, config.width, config.height);
    return scaled;
  };
  const takeFrame = (now: number) => {
    origin ??= now;
    const at = (now - origin) * frameRate / 1000;
    const next = last ? last.slot + 1 : 0;
    // The programme is a little early or late each time. Rounding alone would put two frames in one slot and none in the next.
    const slot = Math.abs(at - next) < SLOT_TOLERANCE ? next : Math.round(at);
    if (slot < next) return;
    const busy = encoder!.encodeQueueSize;
    if (now - paintedAt >= PAUSE_MS) { waitingSince = encoded < taken ? now : null; fullSince = null; }
    paintedAt = now;
    if (waitingSince !== null && now - waitingSince >= (encoded > 0 ? STUCK_MS : FIRST_PICTURE_MS) && taken - encoded >= STUCK_FRAMES) { fail(new Error('The video encoder delivers nothing.')); return; }
    if (busy >= MAX_WAITING_FRAMES) {
      counters.backpressureFrames += 1;
      if (encoded > 0) fullSince ??= now;
      if (fullSince !== null && now - fullSince >= OVERLOADED_MS) fail(new MediaBacklogError('The video encoder could not keep up with the programme.'));
      return;
    }
    if (busy < MAX_WAITING_FRAMES / 2) fullSince = null;
    // Repeating costs almost nothing, but a busy encoder needs the time for what is new.
    if (last) for (let missed = Math.max(next, slot - MAX_WAITING_FRAMES + busy); missed < slot; missed += 1) {
      const repeat = new VideoFrame(last.frame, { timestamp: Math.round(missed * 1e6 / frameRate) });
      encode(repeat, missed);
      repeat.close();
    }
    const frame = new VideoFrame(picture(), { timestamp: Math.round(slot * 1e6 / frameRate) });
    last?.frame.close();
    last = { frame, slot };
    encode(frame, slot);
  };
  const listen = async (track: MediaStreamTrack) => {
    const Processor = (globalThis as unknown as { MediaStreamTrackProcessor: ProcessorConstructor }).MediaStreamTrackProcessor;
    hearing = new Processor({ track, maxBufferSize: MAX_WAITING_SOUNDS }).readable.getReader();
    let delay = Infinity;
    for (;;) {
      const { done, value } = await hearing.read();
      if (done) return;
      try {
        if (value.sampleRate !== SOUND_RATE) throw new Error('The stream sound has an unexpected sample rate.');
        const heardAt = value.timestamp / 1000;
        // The quickest one tells the clocks apart best: the others waited for the renderer.
        delay = Math.min(delay, performance.now() - heardAt);
        const shift = Math.abs(delay) < OTHER_CLOCK_MS ? 0 : delay;
        // What came before the first picture has no place in the stream.
        const at = origin === null ? -1 : heardAt + shift - origin;
        if (at >= 0) add({ track: 'audio', at, key: true, data: toPcm(value) });
      } finally { value.close(); }
    }
  };

  events.state = 'inactive';
  events.start = (timeslice) => {
    pieceMs = timeslice;
    pieceSince = performance.now();
    encoder = new VideoEncoder({ output: receive, error: fail });
    encoder.configure(config);
    events.state = 'recording';
    unsubscribe = subscribeToCanvasFrames(canvas, (_track, missed = 0, rate = frameRate) => {
      const slot = slots.next(rate > 0 ? rate : frameRate, Math.max(0, Math.floor(missed) || 0));
      counters.clockMissedFrames += slot.missed;
      if (!slot.due || events.state !== 'recording') return;
      try { takeFrame(performance.now()); } catch (error) { fail(error); }
    });
    if (sound) listen(sound).catch(fail);
  };
  events.abandon = abandon;
  events.stop = () => {
    if (events.state !== 'recording') return;
    letGo();
    const finished = encoder!.flush().catch(() => undefined);
    void Promise.race([finished, new Promise((resolve) => { setTimeout(resolve, FLUSH_MS); })]).then(() => {
      if (encoder!.state !== 'closed') encoder!.close();
      deliver();
      events.dispatchEvent(new Event('stop'));
    });
  };
  return events;
}
