import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { audioFormats, videoFormats, type AudioFormat, type VideoCodec, type VideoFormat, type VideoStreamInfo } from '@lumacast/media-model';
import { runEngine, type RunOptions, type RunResult } from './run';

/** For an app that has something more important running, such as a live output. */
export interface EngineLimits {
  threads?: number;
  lowPriority?: boolean;
  /** FFmpeg processes at a time, for work that is split up. */
  maxParallel?: number;
  /** Encoders to leave alone, for example the hardware one that is live. */
  avoidEncoders?: readonly string[];
}

/** One FFmpeg and what it can do on this computer. Never assume a GPL encoder: LumaCast's own FFmpeg has none. */
export interface MediaEngine {
  ffmpeg: string;
  /** Not every FFmpeg comes with it. */
  ffprobe?: string;
  version: string;
  /** Hardware encoders are listed only after they encoded a frame here. */
  encoders: ReadonlySet<string>;
  filters: ReadonlySet<string>;
  /** Codecs it can read, by name. */
  decodes?: ReadonlySet<string>;
  limits?: EngineLimits;
}

const windows = process.platform === 'win32';
const usualFolders = process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'] : [];
const hardware = /_(videotoolbox|nvenc|qsv|amf|mf)$/;

/** Best first. A software encoder gives the smallest file for the same look. */
const videoEncoders: Record<VideoCodec, readonly string[]> = {
  h264: ['libx264', 'h264_videotoolbox', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'libopenh264'],
  h265: ['libx265', 'hevc_videotoolbox', 'hevc_nvenc', 'hevc_qsv', 'hevc_amf', 'hevc_mf'],
  av1: ['libsvtav1', 'libaom-av1', 'av1_nvenc', 'av1_qsv', 'av1_amf'],
  vp9: ['libvpx-vp9', 'vp9_qsv'],
};

export function pickVideoEncoder(engine: MediaEngine, codec: VideoCodec): string | undefined {
  return videoEncoders[codec].find((name) => engine.encoders.has(name));
}

const videoCodecsIn: Record<VideoFormat, readonly VideoCodec[]> = {
  mp4: ['h264', 'h265', 'av1', 'vp9'], mov: ['h264', 'h265'], mkv: ['h264', 'h265', 'av1', 'vp9'], webm: ['vp9', 'av1'],
};

/** Best first. FFmpeg's own Opus and Vorbis encoders are left out: they are experimental and sound worse. */
const audioEncoders: Record<AudioFormat, readonly string[]> = {
  mp3: ['libmp3lame'], m4a: ['aac'], wav: ['pcm_s16le'], flac: ['flac'], ogg: ['libvorbis'], opus: ['libopus'], aiff: ['pcm_s16be'],
};

export function pickAudioEncoder(engine: MediaEngine, format: AudioFormat | VideoFormat): string | undefined {
  const names = format === 'webm' ? ['libopus', 'libvorbis'] : format === 'mp4' || format === 'mov' || format === 'mkv' ? ['aac'] : audioEncoders[format];
  return names.find((name) => engine.encoders.has(name));
}

/** Video codecs this FFmpeg can write, in one format or in any. The first is the most widely played. */
export function availableCodecs(engine: MediaEngine, format?: VideoFormat): VideoCodec[] {
  const codecs = format ? videoCodecsIn[format] : (Object.keys(videoEncoders) as VideoCodec[]);
  return codecs.filter((codec) => pickVideoEncoder(engine, codec));
}

/** Video and sound formats this FFmpeg can write. */
export function availableFormats(engine: MediaEngine): (VideoFormat | AudioFormat)[] {
  return [
    ...videoFormats.filter((format) => availableCodecs(engine, format).length && pickAudioEncoder(engine, format)),
    ...audioFormats.filter((format) => pickAudioEncoder(engine, format)),
  ];
}

function namesIn(listing: string): string[] {
  return [...listing.matchAll(/^ [A-Z.|]{2,6} +([\w-]+) /gm)].map((match) => match[1]!);
}

/** Runs `work` on everything, a few at a time. */
async function inTurn<T, R>(items: readonly T[], parallel: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let from = 0; from < items.length; from += parallel) results.push(...await Promise.all(items.slice(from, from + parallel).map(work)));
  return results;
}

/** Builds list hardware encoders whether or not the computer has the hardware. */
async function worksHere(ffmpeg: string, encoder: string, lowPriority?: boolean): Promise<boolean> {
  try {
    await runEngine(ffmpeg, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=black:s=320x240:r=30', '-frames:v', '2',
      '-pix_fmt', encoder.endsWith('_qsv') ? 'nv12' : 'yuv420p', '-c:v', encoder, '-f', 'null', '-'], { idleTimeout: 10_000, lowPriority });
    return true;
  } catch { return false; }
}

/** For an app that brings its own FFmpeg. */
export async function describeMediaEngine({ ffmpeg, ffprobe, limits }: { ffmpeg: string; ffprobe?: string; limits?: EngineLimits }): Promise<MediaEngine> {
  const { lowPriority, maxParallel = 4 } = limits ?? {};
  const list = async (what: string) => (await runEngine(ffmpeg, ['-hide_banner', what], { idleTimeout: 20_000, lowPriority })).stdout.toString();
  const [version, encoderList, filterList, codecList] = await inTurn(['-version', '-encoders', '-filters', '-codecs'], maxParallel, list) as [string, string, string, string];
  const listed = namesIn(encoderList);
  const known = new Set(Object.values(videoEncoders).flat());
  const avoided = new Set(limits?.avoidEncoders);
  const tested = listed.filter((name) => known.has(name) && hardware.test(name) && !avoided.has(name));
  const working = await inTurn(tested, maxParallel, (name) => worksHere(ffmpeg, name, lowPriority));
  const broken = new Set(tested.filter((_, index) => !working[index]));
  const decodes = new Set([...codecList.matchAll(/^ D[A-Z.]{5} (\S+)/gm)].map((match) => match[1]!));
  // FFmpeg's own AV1 decoder is always listed, but only passes the work on to a graphics card.
  if (!/^ D.* av1 .*\(decoders:[^)]*\blib/m.test(codecList)) decodes.delete('av1');
  return {
    ffmpeg, ffprobe,
    version: /^ffmpeg version (\S+)/.exec(version)?.[1] ?? 'unknown',
    encoders: new Set(listed.filter((name) => !broken.has(name) && !avoided.has(name))),
    filters: new Set(namesIn(filterList)),
    decodes,
    limits,
  };
}

async function executableIn(folder: string, name: string): Promise<string | undefined> {
  const file = path.join(folder, windows ? `${name}.exe` : name);
  try {
    await access(file, constants.X_OK);
    return file;
  } catch { return undefined; }
}

/** For an app that uses the person's own FFmpeg. `extraFolders` are searched first, then the PATH, then the usual places a desktop app's PATH leaves out. */
export async function findMediaEngine(extraFolders: readonly string[] = []): Promise<MediaEngine | undefined> {
  const folders = [...new Set([...extraFolders, ...(process.env.PATH ?? '').split(path.delimiter), ...usualFolders].filter(path.isAbsolute))];
  for (const folder of folders) {
    const ffmpeg = await executableIn(folder, 'ffmpeg');
    if (!ffmpeg) continue;
    let ffprobe: string | undefined;
    for (const place of [folder, ...folders]) if ((ffprobe = await executableIn(place, 'ffprobe'))) break;
    try {
      return await describeMediaEngine({ ffmpeg, ffprobe });
    } catch { /* A broken install; try the next one. */ }
  }
  return undefined;
}

const demuxers = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegvideo,mpegts,mpegtsraw,flv,asf,asf_o,mxf,ogg,mp3,wav,flac,aac,aiff,ape,caf,ac3,amr,amrnb,amrwb,wv,tta';

/**
 * Input arguments for a file someone chose: local files and known containers only, so a crafted
 * file cannot make FFmpeg read other files or the network. The path is absolute, so a name that
 * starts with "-" or holds ":" is never read as an option or an address.
 */
export function inputArguments(file: string, limits?: EngineLimits): string[] {
  return [...(limits?.threads ? ['-threads', String(limits.threads)] : []), '-protocol_whitelist', 'file', '-format_whitelist', demuxers, '-i', path.resolve(file)];
}

/** Runs the engine's FFmpeg quietly and within its limits. */
export function runFfmpeg(engine: MediaEngine, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  const { threads, lowPriority } = engine.limits ?? {};
  return runEngine(engine.ffmpeg, ['-hide_banner', '-v', 'error', '-nostdin', ...(threads ? ['-filter_threads', String(threads)] : []), ...args], { lowPriority, ...options });
}

/**
 * The start of every video filter chain, for exports, samples, stills and strips alike: whole frames,
 * then square pixels at the size the file is shown. FFmpeg has already turned the picture upright.
 */
export function uprightFilters(video: VideoStreamInfo): string[] {
  return [...(video.interlaced ? ['bwdif=mode=send_frame'] : []), `scale=${video.width}:${video.height}`, 'setsar=1'];
}
