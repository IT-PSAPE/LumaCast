import {
  clampCrop, isWholeCrop, outputSize, type EncodeSpeed, type VideoCodec, type VideoExport, type VideoFormat, type VideoStreamInfo,
} from '@lumacast/media-model';
import { availableCodecs, pickVideoEncoder, uprightFilters, type MediaEngine } from './engine';
import { MediaToolError } from './run';

/** How one encoder is told what to do. Its `level` is a CRF, a quality number or, where it has neither, kbps. */
interface Encoder {
  /** Best to worst, over the whole of the quality slider. */
  levels: readonly number[];
  quality: (level: number) => string[];
  extra?: (speed: EncodeSpeed, threads?: number) => string[];
  /** Only these reach a data rate by looking at the video twice. Others accept `-pass` and ignore it. */
  twoPass?: boolean;
  /** Has no scale of its own, so levels are kbps worked out from the picture size. */
  byRate?: boolean;
  pixels: string;
  /** Left out when it only writes 8 bits. */
  deepPixels?: string;
}

const crf = (level: number) => ['-crf', level.toFixed(1)];
const whole = (option: string) => (level: number) => [option, String(Math.round(level))];
const bySpeed = (option: string, faster: string, balanced: string, smaller: string) =>
  (speed: EncodeSpeed) => [option, { faster, balanced, smaller }[speed]];
const crfLevels = [17, 23, 30, 39];
const nvencQuality = (level: number) => ['-rc', 'vbr', '-b:v', '0', '-cq', String(Math.round(level))];
const amfQuality = (level: number) => ['-rc', 'qvbr', '-qvbr_quality_level', String(Math.round(level))];
const nvencExtra = (speed: EncodeSpeed) => ['-tune', 'hq', ...bySpeed('-preset', 'p4', 'p6', 'p7')(speed)];
const mediaFoundation = { levels: [85, 65, 45, 20], quality: (level: number) => ['-rate_control', 'quality', '-quality', String(Math.round(level))], pixels: 'nv12' };
const videoToolbox = {
  levels: [80, 65, 48, 25], quality: whole('-q:v'), extra: () => ['-allow_sw', '1'],
  // Constant quality needs Apple silicon.
  ...(process.platform === 'darwin' && process.arch !== 'arm64' ? { byRate: true } : {}),
};

const encoders: Record<string, Encoder> = {
  libx264: { levels: crfLevels, quality: crf, extra: bySpeed('-preset', 'veryfast', 'medium', 'slow'), twoPass: true, pixels: 'yuv420p' },
  libx265: {
    levels: crfLevels, quality: crf, twoPass: true, pixels: 'yuv420p10le', deepPixels: 'yuv420p10le',
    extra: bySpeed('-preset', 'superfast', 'veryfast', 'medium'),
  },
  libsvtav1: {
    levels: [20, 32, 45, 58], quality: whole('-crf'), pixels: 'yuv420p10le', deepPixels: 'yuv420p10le',
    extra: (speed, threads) => [...bySpeed('-preset', '10', '8', '5')(speed), ...(threads ? ['-svtav1-params', `lp=${Math.min(6, threads)}`] : [])],
  },
  'libaom-av1': {
    levels: [20, 32, 45, 58], quality: (level) => [...whole('-crf')(level), '-b:v', '0'], twoPass: true, pixels: 'yuv420p', deepPixels: 'yuv420p10le',
    extra: (speed) => ['-row-mt', '1', '-tiles', '2x2', ...bySpeed('-cpu-used', '8', '6', '4')(speed)],
  },
  'libvpx-vp9': {
    levels: [20, 32, 44, 57], quality: (level) => [...whole('-crf')(level), '-b:v', '0'], twoPass: true, pixels: 'yuv420p', deepPixels: 'yuv420p10le',
    extra: (speed) => ['-deadline', 'good', '-row-mt', '1', '-tile-columns', '2', ...bySpeed('-cpu-used', '5', '4', '2')(speed)],
  },
  h264_videotoolbox: { ...videoToolbox, pixels: 'yuv420p' },
  hevc_videotoolbox: { ...videoToolbox, pixels: 'p010le', deepPixels: 'p010le' },
  h264_nvenc: { levels: [19, 25, 32, 42], quality: nvencQuality, extra: nvencExtra, pixels: 'yuv420p' },
  hevc_nvenc: { levels: [19, 25, 32, 42], quality: nvencQuality, extra: nvencExtra, pixels: 'yuv420p', deepPixels: 'p010le' },
  av1_nvenc: { levels: [22, 32, 42, 54], quality: nvencQuality, extra: nvencExtra, pixels: 'yuv420p', deepPixels: 'p010le' },
  h264_amf: { levels: [19, 25, 32, 42], quality: amfQuality, extra: () => ['-usage', 'high_quality'], pixels: 'nv12' },
  hevc_amf: { levels: [19, 25, 32, 42], quality: amfQuality, extra: () => ['-usage', 'high_quality'], pixels: 'nv12', deepPixels: 'p010le' },
  av1_amf: { levels: [19, 25, 32, 42], quality: amfQuality, extra: () => ['-usage', 'high_quality'], pixels: 'nv12', deepPixels: 'p010le' },
  h264_qsv: { levels: [18, 24, 31, 41], quality: whole('-global_quality'), extra: bySpeed('-preset', 'fast', 'slow', 'veryslow'), pixels: 'nv12' },
  hevc_qsv: { levels: [18, 24, 31, 41], quality: whole('-global_quality'), extra: bySpeed('-preset', 'fast', 'slow', 'veryslow'), pixels: 'nv12', deepPixels: 'p010le' },
  av1_qsv: { levels: [18, 24, 31, 41], quality: whole('-global_quality'), extra: bySpeed('-preset', 'fast', 'slow', 'veryslow'), pixels: 'nv12', deepPixels: 'p010le' },
  vp9_qsv: { levels: [30, 55, 90, 160], quality: whole('-global_quality'), pixels: 'nv12', deepPixels: 'p010le' },
  h264_mf: { ...mediaFoundation, extra: () => ['-scenario', 'archive'] },
  hevc_mf: { ...mediaFoundation, extra: () => ['-scenario', 'archive'] },
  libopenh264: { levels: [], quality: () => [], byRate: true, extra: () => ['-rc_mode', 'bitrate'], pixels: 'yuv420p' },
};

/** Everything about the picture side of one export, shared by the trial encodes and the real one. */
export interface VideoPlan {
  codec: VideoCodec;
  encoder: string;
  twoPass: boolean;
  levels: readonly number[];
  size: { width: number; height: number };
  framesPerSecond: number;
  /** The smallest change of level this encoder follows. */
  step: number;
  /** The filter chain, without the pixel format. */
  filters: string;
  pixels: string;
  /** Encoder arguments for a level, or for a data rate in bits per second. */
  encode(target: { level: number } | { bits: number }, pass?: 1 | 2): string[];
}

const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);

/** The size a video comes out at: cropped, turned and never enlarged. Encoders need even sides. */
export function videoSize(video: VideoStreamInfo, choice: VideoExport, shrink = 1): { width: number; height: number } {
  const { width, height } = outputSize(video, { ...choice.framing, crop: choice.framing.crop && clampCrop(choice.framing.crop, video) });
  const scale = Math.min(1, (choice.resolution ?? Infinity) / Math.min(width, height)) * shrink;
  if (scale === 1) return { width: even(width), height: even(height) };
  return { width: even(Math.round(width * scale / 2) * 2), height: even(Math.round(height * scale / 2) * 2) };
}

/** 29.97 and its family are fractions; the decimals would drift over a long film. */
function frameRate(rate: number): string {
  const near = Math.round(rate * 1.001);
  return Math.abs(rate * 1.001 - near) < 0.004 && Math.abs(rate - Math.round(rate)) > 0.004 ? `${near * 1000}/1001` : String(Number(rate.toFixed(4)));
}

/**
 * What the encoder counts time in. FFmpeg would take one tick for each frame of the average rate, and drop frames that
 * come closer together. Four keep a steady video steady, even from a file that rounds its times to milliseconds.
 */
function clock(rate: number, steady: boolean): string {
  if (!steady) return '1/90000';
  const ticks = rate * 4;
  const near = [1, 1.001].find((family) => Math.abs(ticks * family - Math.round(ticks * family)) < 0.02);
  return near ? `${near * 1000}/${Math.round(ticks * near) * 1000}` : `1000/${Math.round(ticks * 1000)}`;
}

/** HDR into ordinary colour, for exports, samples, stills and strips alike. Goes after any scaling. */
export function colourFilters(engine: MediaEngine): string[] {
  if (engine.filters.has('zscale') && engine.filters.has('tonemap')) {
    return ['zscale=transfer=linear:npl=203', 'format=gbrpf32le', 'zscale=primaries=bt709', 'tonemap=mobius:desat=0', 'zscale=transfer=bt709:matrix=bt709:range=limited'];
  }
  return ['scale=out_transfer=bt709:out_primaries=bt709:out_color_matrix=bt709:out_range=tv'];
}

export function chooseCodec(engine: MediaEngine, format: VideoFormat, wanted?: VideoCodec): VideoCodec {
  const codecs = availableCodecs(engine, format);
  const codec = wanted ? codecs.find((each) => each === wanted) : codecs[0];
  if (!codec) throw new MediaToolError('failed', 'This FFmpeg cannot write that kind of video.');
  return codec;
}

/** `shrink` makes the picture smaller still, for a typed size its encoder cannot otherwise reach. */
export function planVideo(engine: MediaEngine, video: VideoStreamInfo, choice: VideoExport, shrink = 1): VideoPlan {
  const codec = chooseCodec(engine, choice.format, choice.codec);
  const encoder = pickVideoEncoder(engine, codec)!;
  const settings = encoders[encoder]!;
  const { crop, rotation = 0, mirrored } = choice.framing;
  const { speed = 1, encodeSpeed = 'balanced' } = choice;
  const threads = engine.limits?.threads;
  const size = videoSize(video, choice, shrink);
  const natural = videoSize(video, { ...choice, resolution: undefined });
  const keepHdr = video.hdr && choice.colour === 'keep' && !!settings.deepPixels;

  const filters = uprightFilters(video);
  if (crop && !isWholeCrop(crop, video)) {
    const { x, y, width, height } = clampCrop(crop, video);
    filters.push(`crop=${width}:${height}:${x}:${y}`);
  }
  if (rotation === 90) filters.push('transpose=clock');
  if (rotation === 180) filters.push('hflip', 'vflip');
  if (rotation === 270) filters.push('transpose=cclock');
  if (mirrored) filters.push('hflip');
  // Losing one odd line is sharper than scaling the whole picture by a hair.
  filters.push(size.width === natural.width && size.height === natural.height
    ? `crop=${size.width}:${size.height}:0:0` : `scale=${size.width}:${size.height}:flags=lanczos`);
  if (video.hdr && !keepHdr) filters.push(...colourFilters(engine));
  if (speed !== 1) filters.push(`setpts=PTS/${speed}`);
  const source = video.framesPerSecond ?? 30;
  const fastest = Math.max(source, video.fastestFrames ?? 0);
  const limit = Math.min(fastest, choice.framesPerSecond ?? Infinity);
  const framesPerSecond = Math.min(source * speed, limit);
  const steadied = fastest * speed > limit * 1.005;
  if (steadied) filters.push(`fps=${frameRate(limit)}`);
  filters.push('setsar=1');

  const pixels = keepHdr ? settings.deepPixels! : settings.pixels;
  // Left to itself FFmpeg uses the old standard-definition colours and does not say so.
  if (video.rgb && !video.hdr) filters.push('scale=out_color_matrix=bt709:out_range=tv', `format=${pixels}`, 'setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709');
  const pixelRate = size.width * size.height * framesPerSecond;
  const levels = settings.byRate ? [0.25, 0.1, 0.04, 0.012].map((bits) => Math.ceil(bits * pixelRate / 1000)) : settings.levels;
  return {
    codec, encoder, twoPass: !!settings.twoPass, levels, step: settings.quality === crf ? 0.1 : 1, size, framesPerSecond, filters: filters.join(','), pixels,
    encode(target, pass) {
      const bits = 'bits' in target ? target.bits : settings.byRate ? target.level * 1000 : undefined;
      const x265 = encoder === 'libx265' ? ['log-level=error', ...(threads ? [`pools=${threads}`] : []), ...(pass ? [`pass=${pass}`] : [])] : [];
      return [
        '-c:v', encoder, ...(settings.extra?.(encodeSpeed, threads) ?? []),
        ...(bits === undefined ? settings.quality((target as { level: number }).level) : ['-b:v', String(Math.round(bits))]),
        ...(x265.length ? ['-x265-params', x265.join(':')] : pass ? ['-pass', String(pass)] : []),
        ...(threads ? ['-threads:v', String(threads)] : []),
        '-pix_fmt', pixels,
        ...(steadied ? [] : ['-enc_time_base:v', clock(source * speed, fastest <= source * 1.005)]),
        // A whole picture every five seconds, so a player can jump about.
        '-g', String(Math.min(600, Math.max(1, Math.round(framesPerSecond * 5)))),
        ...(codec === 'h265' && choice.format !== 'mkv' ? ['-tag:v', 'hvc1'] : []),
      ];
    },
  };
}
