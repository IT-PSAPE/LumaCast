import type { NdiFrame } from '@lumacast/stream-model';
import { fitCanvasToOutput, type VideoSize } from '../canvas/output-scaling';

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

export type NdiVideo = Extract<NdiFrame, { kind: 'video' }>;
export type NdiAudio = Extract<NdiFrame, { kind: 'audio' }>;

export function isNdiVideoI422(frame: NdiVideo): boolean {
  return frame.format === 'I422';
}

export function validateNdiVideo(frame: NdiVideo): void {
  const { width, height, stride, data } = frame;
  const planar = isNdiVideoI422(frame);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || width * height > 8_294_400 || !Number.isInteger(stride) || stride < width * (planar ? 1 : 4)
    || (planar && stride % 2 !== 0) || data.byteLength < stride * height * (planar ? 2 : 1)) throw new Error('Invalid NDI video frame.');
}

/** Where each plane starts, and the bytes in one of its rows. */
export function ndiVideoLayout(frame: NdiVideo): PlaneLayout[] {
  const { stride, height } = frame;
  if (!isNdiVideoI422(frame)) return [{ offset: 0, stride }];
  return [{ offset: 0, stride }, { offset: stride * height, stride: stride / 2 }, { offset: stride * height * 1.5, stride: stride / 2 }];
}

function i422Rgba(frame: NdiVideo): Uint8ClampedArray<ArrayBuffer> {
  const { width, height, data } = frame;
  const [luma, u, v] = ndiVideoLayout(frame);
  const result = new Uint8ClampedArray(width * height * 4);
  const standard = width <= 720 && height <= 576;
  const [vr, ug, vg, ub] = standard ? [1.596, 0.392, 0.813, 2.017] : [1.793, 0.213, 0.533, 2.112];
  for (let y = 0, to = 0; y < height; y++) {
    for (let x = 0; x < width; x++, to += 4) {
      const light = (data[luma!.offset + y * luma!.stride + x]! - 16) * 1.164;
      const cb = data[u!.offset + y * u!.stride + (x >> 1)]! - 128;
      const cr = data[v!.offset + y * v!.stride + (x >> 1)]! - 128;
      result[to] = light + vr! * cr;
      result[to + 1] = light - ug! * cb - vg! * cr;
      result[to + 2] = light + ub! * cb;
      result[to + 3] = 255;
    }
  }
  return result;
}

export function ndiVideoRgba(frame: NdiVideo): Uint8ClampedArray<ArrayBuffer> {
  validateNdiVideo(frame);
  if (isNdiVideoI422(frame)) return i422Rgba(frame);
  const { width, height, stride, data } = frame;
  const result = new Uint8ClampedArray(width * height * 4);
  // Native receive frames are normally tightly packed and aligned. Swap
  // channels a word at a time to keep video conversion off the audio budget.
  if (LITTLE_ENDIAN && data.byteOffset % 4 === 0 && stride % 4 === 0) {
    const source = new Uint32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4));
    const target = new Uint32Array(result.buffer);
    const wordsPerRow = stride / 4;
    for (let y = 0; y < height; y++) {
      const sourceRow = y * wordsPerRow;
      const targetRow = y * width;
      for (let x = 0; x < width; x++) {
        const pixel = source[sourceRow + x]!;
        target[targetRow + x] = (pixel & 0xff00ff00) | ((pixel & 0xff) << 16) | ((pixel >>> 16) & 0xff);
      }
    }
    return result;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = y * stride + x * 4;
      const to = (y * width + x) * 4;
      result[to] = data[from + 2];
      result[to + 1] = data[from + 1];
      result[to + 2] = data[from];
      result[to + 3] = data[from + 3];
    }
  }
  return result;
}

export function ndiAudioChannels(frame: NdiAudio): Float32Array[] {
  const stride = frame.channelStrideBytes / 4;
  if (!Number.isInteger(frame.sampleRate) || frame.sampleRate < 8000 || frame.sampleRate > 192000
    || !Number.isInteger(frame.channels) || frame.channels < 1 || frame.channels > 16
    || !Number.isInteger(frame.samplesPerChannel) || frame.samplesPerChannel < 1 || frame.samplesPerChannel > 192000
    || !Number.isInteger(stride) || stride < frame.samplesPerChannel
    || frame.data.length < stride * (frame.channels - 1) + frame.samplesPerChannel) {
    throw new Error('Invalid NDI audio frame.');
  }
  return Array.from({ length: Math.min(2, frame.channels) }, (_, channel) => {
    const result = frame.data.slice(channel * stride, channel * stride + frame.samplesPerChannel);
    for (let i = 0; i < result.length; i++) result[i] = Number.isFinite(result[i]) ? Math.max(-1, Math.min(1, result[i])) : 0;
    return result;
  });
}

export function ndiOutputSize(width: number, height: number) {
  const scale = Math.min(1, 1920 / width, 1080 / height);
  return { width: Math.max(2, Math.floor(width * scale / 2) * 2), height: Math.max(2, Math.floor(height * scale / 2) * 2) };
}

export function ndiOutputFrameRate(frameRate: number) {
  return Number.isFinite(frameRate) ? Math.min(120, Math.max(1, frameRate)) : 30;
}

export interface NdiOutputFormat {
  width: number;
  height: number;
  frameRateN: number;
  frameRateD: number;
}

/** Match conventional NTSC rates entered to two decimal places. */
export function ndiOutputRateRatio(frameRate: number): { frameRateN: number; frameRateD: number } {
  const fps = ndiOutputFrameRate(frameRate);
  const ntsc = [24_000, 30_000, 48_000, 60_000, 96_000, 120_000]
    .find((numerator) => Math.round(numerator / 1001 * 100) === Math.round(fps * 100));
  if (ntsc) return { frameRateN: ntsc, frameRateD: 1001 };
  const numerator = Math.round(fps * 1000);
  let a = numerator;
  let b = 1000;
  while (b) [a, b] = [b, a % b];
  return { frameRateN: numerator / a, frameRateD: 1000 / a };
}

export function ndiOutputFormat(output: { width: number; height: number; frameRate: number }): NdiOutputFormat {
  return { ...ndiOutputSize(output.width, output.height), ...ndiOutputRateRatio(output.frameRate) };
}

/** Fit the current Program inside the active sender's fixed frame size. */
export function drawNdiProgramFrame(drawing: CanvasRenderingContext2D, program: HTMLCanvasElement | VideoFrame, output: VideoSize): boolean {
  const size = 'displayWidth' in program ? { width: program.displayWidth, height: program.displayHeight } : program;
  if (size.width < 1 || size.height < 1 || output.width < 1 || output.height < 1) return false;
  if (size.width * output.height === size.height * output.width) {
    drawing.drawImage(program, 0, 0, output.width, output.height);
    return true;
  }
  const viewport = fitCanvasToOutput(size, output);
  drawing.fillStyle = '#000000';
  drawing.fillRect(0, 0, output.width, output.height);
  drawing.drawImage(program, viewport.x, viewport.y, viewport.width, viewport.height);
  return true;
}

export function sameNdiOutputFormat(a: NdiOutputFormat, b: NdiOutputFormat): boolean {
  return a.width === b.width && a.height === b.height && a.frameRateN * b.frameRateD === b.frameRateN * a.frameRateD;
}

export function ndiFormatFps(format: NdiOutputFormat): number {
  return Number((format.frameRateN / format.frameRateD).toFixed(2));
}

/** Advance on the original clock, skipping missed slots without replaying old frames. */
export function nextNdiFrameDeadline(previous: number, now: number, interval: number): { deadline: number; skipped: number } {
  const next = previous + interval;
  const skipped = Math.max(0, Math.floor((now - next) / interval));
  return { deadline: next + skipped * interval, skipped };
}
