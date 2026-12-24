import type { VideoStreamInfo } from '@lumacast/media-model';
import { colourFilters } from './encoding';
import { inputArguments, runFfmpeg, uprightFilters, type MediaEngine } from './engine';
import { probeMedia } from './probe';
import { MediaToolError } from './run';

export interface PreviewOptions {
  signal?: AbortSignal;
  /** From `probeMedia`. Left out, the file is probed first. */
  video?: VideoStreamInfo;
}

const usualParallel = 3;
const waveRate = 8000;
const shortestPart = 300;

async function videoOf(engine: MediaEngine, file: string, { video, signal }: PreviewOptions): Promise<VideoStreamInfo> {
  const found = video ?? (await probeMedia(engine, file, signal)).video;
  if (!found) throw new MediaToolError('failed', 'The file has no picture.');
  return found;
}

interface Shot {
  at: number;
  width: number;
  height: number;
  quality: number;
  keyframe?: boolean;
  /** Skips the smoothing between blocks, which cannot be seen this small and takes time. */
  rough?: boolean;
}

/** One JPEG. Undefined when the file has no picture at that time. */
async function grab(engine: MediaEngine, file: string, video: VideoStreamInfo, shot: Shot, signal?: AbortSignal): Promise<Buffer | undefined> {
  const { stdout } = await runFfmpeg(engine, [
    // Seeking before the input jumps through the index, so the length of the file does not matter.
    ...(shot.rough ? ['-skip_loop_filter', 'all'] : []), ...(shot.keyframe ? ['-noaccurate_seek'] : []), '-ss', shot.at.toFixed(3),
    ...inputArguments(file, { threads: 2, ...engine.limits }), '-map', '0:V:0', '-frames:v', '1',
    // Otherwise a frame from before the asked time is dropped and decoding runs on until it is reached.
    '-fps_mode', 'passthrough',
    '-vf', [
      ...uprightFilters(video), `scale=${shot.width}:${shot.height}`, ...(video.hdr ? colourFilters(engine) : []),
      // JPEG has one fixed colour matrix; without naming it, HD colours shift.
      'scale=out_color_matrix=bt601:out_range=pc', 'format=yuvj420p',
    ].join(','),
    '-c:v', 'mjpeg', '-q:v', String(shot.quality), '-f', 'image2pipe', 'pipe:1',
  ], { signal, idleTimeout: 30_000 });
  return stdout.length ? stdout : undefined;
}

/** The frame at a time, as a JPEG no longer than `edge` on its longest side. Past the end it is one of the last frames. */
export async function stillFrame(engine: MediaEngine, file: string, at: number, edge: number, options: PreviewOptions = {}): Promise<Buffer> {
  const video = await videoOf(engine, file, options);
  const scale = Math.min(1, edge / Math.max(video.width, video.height));
  const size = { width: Math.max(1, Math.round(video.width * scale)), height: Math.max(1, Math.round(video.height * scale)) };
  // The sound can outlast the picture, so step back until there is one.
  for (let back = 0; ; back = back * 2 || 0.2) {
    const time = Math.max(0, at - back);
    const frame = await grab(engine, file, video, { at: time, ...size, quality: 3 }, options.signal);
    if (frame) return frame;
    if (!time) break;
  }
  throw new MediaToolError('failed', 'The file has no picture at that time.');
}

/** `count` small JPEGs, each from the middle of its slot. A frame that cannot be read repeats the nearest one that could. */
export async function filmStrip(
  engine: MediaEngine, file: string,
  { start, end, count, height }: { start: number; end: number; count: number; height: number }, options: PreviewOptions = {},
): Promise<Buffer[]> {
  const { signal } = options;
  const video = await videoOf(engine, file, options);
  const step = (end - start) / count;
  const width = Math.max(1, Math.round(height * video.width / video.height));
  const frames = Array.from<Buffer | undefined>({ length: count });
  let failure: unknown;
  let next = 0;
  async function work() {
    while (next < count) {
      const index = next++;
      const shot = { at: start + (index + 0.5) * step, width, height, quality: 6, rough: true };
      try {
        // Far apart, the key frame before each time is close enough and needs one frame decoded instead of hundreds.
        frames[index] = await grab(engine, file, video, { ...shot, keyframe: step > 10 }, signal)
          // The last picture can start a little before the file ends.
          ?? await grab(engine, file, video, { ...shot, at: Math.max(0, shot.at - 0.5) }, signal);
      } catch (error) {
        signal?.throwIfAborted();
        failure = error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(count, engine.limits?.maxParallel ?? usualParallel) }, work));
  const good = frames.flatMap((frame, index) => (frame ? [index] : []));
  if (!good.length) throw failure ?? new MediaToolError('failed', 'The file has no picture in this part.');
  return frames.map((frame, index) => frame
    ?? frames[good.reduce((best, other) => (Math.abs(other - index) < Math.abs(best - index) ? other : best))]!);
}

/** The loudest point of each of `points` equal parts, 0 to 1. Sound is read as a stream and never held. */
export async function waveform(
  engine: MediaEngine, file: string, { start, end, points }: { start: number; end: number; points: number }, options: { signal?: AbortSignal } = {},
): Promise<number[]> {
  const peaks = new Uint16Array(points);
  const step = (end - start) / points;
  const failed = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, failed.signal]) : failed.signal;

  async function read(from: number, to: number) {
    let sample = 0;
    let half: Buffer | undefined;
    await runFfmpeg(engine, [
      '-ss', (start + from * step).toFixed(3), '-t', ((to - from) * step).toFixed(3), ...inputArguments(file, engine.limits), '-map', '0:a:0',
      // Silence is filled in where the sound starts late or has a gap, so peaks stay under their picture.
      '-af', `aresample=${waveRate}:async=1:first_pts=0`, '-ac', '1', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
    ], {
      signal,
      stdout(chunk) {
        const data = half ? Buffer.concat([half, chunk]) : chunk;
        const whole = data.length - data.length % 2;
        half = whole < data.length ? Buffer.from(data.subarray(whole)) : undefined;
        for (let at = 0; at < whole; at += 2) {
          const point = from + Math.floor(sample++ / (step * waveRate));
          const level = Math.abs(data.readInt16LE(at));
          if (point < to && level > peaks[point]!) peaks[point] = level;
        }
      },
    });
  }

  // Decoding is single-threaded, so a long file is read in a few parts at once.
  const parallel = engine.limits?.maxParallel ?? usualParallel;
  const parts = Math.max(1, Math.min(parallel, points, Math.floor((end - start) / shortestPart)));
  const edges = Array.from({ length: parts + 1 }, (_, index) => Math.round(points * index / parts));
  try {
    await Promise.all(edges.slice(1).map((to, index) => read(edges[index]!, to)));
  } catch (error) {
    failed.abort();
    throw error;
  }
  return Array.from(peaks, (peak) => Math.min(1, peak / 32_767));
}
