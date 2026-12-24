import { stat } from 'node:fs/promises';
import type { MediaInfo } from '@lumacast/media-model';
import { inputArguments, runFfmpeg, type MediaEngine } from './engine';
import { runEngine } from './run';
import { bytesIn, readPackets } from './source';

/** One track. `index` is its place in the file, as FFmpeg's `-map 0:index` wants it. */
export interface Track { index: number; codec: string; title?: string; language?: string; bitsPerSecond?: number; sampleRate?: number }

/** What an export needs to know beyond `MediaInfo`. */
export interface SourceTracks {
  info: MediaInfo;
  audio: Track[];
  /** Text subtitles only. Picture subtitles cannot be turned into text. */
  subtitles: Track[];
  /** Left out when its size is unknown, because no file can hold it then. */
  cover?: Track;
  /** Sound samples hold more than 16 bits. */
  deepSound: boolean;
}

interface RawStream {
  index: number;
  type: string;
  codec: string;
  width?: number;
  height?: number;
  /** Width of a pixel over its height. */
  pixelShape?: number;
  turned?: boolean;
  pixels?: string;
  transfer?: string;
  interlaced?: boolean;
  rate?: number;
  fastest?: number;
  bits?: number;
  channels?: number;
  sampleRate?: number;
  deep?: boolean;
  cover?: boolean;
  tags: Record<string, string>;
}
interface RawFile { duration?: number; guessed?: boolean; tags: Record<string, string>; streams: RawStream[] }

const probeTimeout = 20_000;
const textSubtitles = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);

/** What programs write when a track has no name of its own. */
const plainHandler = /handler|core media|mainconcept|gpac|iso media|^\W*$/i;

function positive(value?: string | number): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function ratio(text = ''): number | undefined {
  const [top, bottom] = text.split(/[/:]/).map(Number);
  return bottom ? positive(top! / bottom) : undefined;
}

function lowerCased(tags: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(Object.entries(tags).map(([name, value]) => [name.toLowerCase(), value]));
}

/** Containers with a time base of a millisecond or finer can only guess at a rate, and then guess that. */
function frameRates(average?: number, finest?: number): Pick<RawStream, 'rate' | 'fastest'> {
  const believable = (rate?: number) => rate && rate <= 240 ? rate : undefined;
  const rate = believable(average) ?? believable(finest);
  // No camera records at 16.46 a second: that is an average, even where a file gives it as its finest rate too.
  const steady = !!rate && [rate, rate * 1.001, rate * 2].some((each) => Math.abs(each - Math.round(each)) < 0.02);
  return { rate, fastest: rate && Math.max(rate, finest ? (steady || finest > rate * 1.005 ? believable(finest) : undefined) ?? 60 : 0) };
}

interface ProbeJson {
  format?: { duration?: string; format_name?: string; tags?: Record<string, string> };
  streams?: {
    index: number; codec_type?: string; codec_name?: string; width?: number; height?: number; sample_aspect_ratio?: string; pix_fmt?: string;
    color_transfer?: string; field_order?: string; avg_frame_rate?: string; r_frame_rate?: string; bit_rate?: string; duration?: string;
    channels?: number; sample_rate?: string; bits_per_raw_sample?: string; bits_per_sample?: number;
    disposition?: { attached_pic?: number }; tags?: Record<string, string>; side_data_list?: { rotation?: number }[];
  }[];
}

async function askFfprobe({ limits }: MediaEngine, ffprobe: string, file: string, signal?: AbortSignal): Promise<RawFile> {
  const { stdout } = await runEngine(ffprobe, ['-v', 'error', '-show_entries',
    'format=duration,format_name:format_tags:stream=index,codec_type,codec_name,width,height,sample_aspect_ratio,pix_fmt,color_transfer,field_order,'
    + 'avg_frame_rate,r_frame_rate,bit_rate,duration,channels,sample_rate,bits_per_raw_sample,bits_per_sample'
    + ':stream_disposition=attached_pic:stream_tags:stream_side_data=rotation',
    '-of', 'json', ...inputArguments(file)], { signal, idleTimeout: probeTimeout, lowPriority: limits?.lowPriority });
  const { format, streams = [] } = JSON.parse(stdout.toString()) as ProbeJson;
  return {
    duration: positive(format?.duration) ?? positive(Math.max(0, ...streams.map((stream) => positive(stream.duration) ?? 0))),
    guessed: format?.format_name === 'aac',
    tags: lowerCased(format?.tags),
    streams: streams.map((stream) => {
      const tags = lowerCased(stream.tags);
      return {
        index: stream.index, type: stream.codec_type ?? '', codec: stream.codec_name ?? 'unknown',
        width: stream.width, height: stream.height, pixelShape: ratio(stream.sample_aspect_ratio),
        turned: stream.side_data_list?.some(({ rotation = 0 }) => Math.abs(rotation) % 180 === 90),
        pixels: stream.pix_fmt, transfer: stream.color_transfer, interlaced: /^(tt|bb|tb|bt)$/.test(stream.field_order ?? ''),
        ...frameRates(ratio(stream.avg_frame_rate), ratio(stream.r_frame_rate)),
        bits: positive(stream.bit_rate) ?? positive(tags.bps),
        channels: stream.channels, sampleRate: positive(stream.sample_rate),
        deep: Math.max(positive(stream.bits_per_raw_sample) ?? 0, stream.bits_per_sample ?? 0) > 16,
        cover: !!stream.disposition?.attached_pic, tags,
      };
    }),
  };
}

/** Reads the description FFmpeg prints about its input, for engines that come without ffprobe. */
export function readFfmpegListing(log: string): RawFile {
  const file: RawFile = { tags: {}, streams: [], guessed: /^Input #0, aac,/m.test(log) };
  let stream: RawStream | undefined;
  // Where the tags that follow belong. Chapters and TV programmes have titles of their own.
  let tags: Record<string, string> | undefined = file.tags;
  for (const line of log.split('\n')) {
    if (/^(Output #|Stream mapping:)/.test(line)) break;
    const duration = /^ +Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(line);
    if (duration) { file.duration = positive(Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])); continue; }
    const track = /^ +Stream #0:(\d+)(?:\[\w+\])?(?:\(([^)]*)\))?: (\w+): (\w+)(.*)$/.exec(line);
    if (track) {
      const [, index, language, type, codec, rest = ''] = track;
      const size = /, (\d{1,5})x(\d{1,5})/.exec(rest);
      const pixels = /, ([a-z][a-z0-9]*)[(,]/.exec(rest);
      const channels = /Hz, (\w+)(?:\.(\d))?/.exec(rest);
      stream = {
        index: Number(index), type: type!.toLowerCase(), codec: codec!,
        width: positive(size?.[1]), height: positive(size?.[2]), pixelShape: ratio(/SAR (\d+:\d+)/.exec(rest)?.[1]),
        pixels: pixels?.[1], transfer: /smpte2084|arib-std-b67/.exec(rest)?.[0],
        interlaced: /(top|bottom) (coded )?first/.test(rest),
        ...frameRates(positive(/([\d.]+) fps/.exec(rest)?.[1]), positive(/([\d.]+)k? tbr/.exec(rest.replace(/([\d.]+)k tbr/, '1000 tbr'))?.[1])),
        bits: positive(Number(/(\d+) kb\/s/.exec(rest)?.[1]) * 1000),
        channels: channels ? (channels[1] === 'mono' ? 1 : channels[1] === 'stereo' ? 2 : (positive(channels[1]) ?? 2) + Number(channels[2] ?? 0)) : undefined,
        sampleRate: positive(/(\d+) Hz/.exec(rest)?.[1]), deep: /\((?:24|32) bit\)|pcm_[sf](?:24|32|64)/.test(`${codec}${rest}`),
        cover: rest.includes('(attached pic)'), tags: language && language !== 'und' ? { language } : {},
      };
      file.streams.push(stream);
      tags = stream.tags;
      continue;
    }
    if (/^ +(Chapters?|Program|Stream group)\b/.test(line)) { tags = undefined; continue; }
    if (stream && /displaymatrix: rotation of -?(90|270)(\.0+)? degrees/.test(line)) stream.turned = true;
    const tag = /^ {4,}(\w+) *: (.*)$/.exec(line);
    if (tag && tags) tags[tag[1]!.toLowerCase()] ??= tag[2]!.trim();
  }
  for (const each of file.streams) each.bits ??= positive(each.tags.bps);
  return file;
}

async function askFfmpeg(engine: MediaEngine, file: string, signal?: AbortSignal): Promise<RawFile> {
  // Opens the file and stops before the first packet. Its description only comes out at the "info" level.
  const { log } = await runFfmpeg(engine, ['-v', 'info', '-t', '0', ...inputArguments(file, engine.limits),
    '-map', '0:V?', '-map', '0:a?', '-c', 'copy', '-f', 'null', '-'], { signal, idleTimeout: probeTimeout });
  return readFfmpegListing(log);
}

/** Recordings that were cut short, and browser recordings, do not say how long they are. */
async function countDuration(engine: MediaEngine, file: string, signal?: AbortSignal): Promise<number | undefined> {
  let seconds = 0;
  await runFfmpeg(engine, [...inputArguments(file, engine.limits), '-map', '0:V?', '-map', '0:a?', '-c', 'copy', '-f', 'null', '-'],
    { signal, onProgress: (at) => { seconds = at; } });
  return positive(seconds);
}

/** Up to this size every packet is counted; larger files are judged by three short stretches. */
const countable = 300e6;

/** Matroska, WebM and MPEG-TS seldom say how much each track takes. */
async function fillRates(engine: MediaEngine, file: string, bytes: number, duration: number, streams: RawStream[], signal?: AbortSignal): Promise<void> {
  const whole = bytes <= countable;
  // A large file's picture is what the sound leaves, which is closer than a few stretches of it.
  const unknown = streams.filter((stream) => !stream.bits && (whole || stream.type === 'audio'));
  if (!unknown.length) return;
  const length = 10;
  const stretches = whole ? [[]] : [0.2, 0.5, 0.8].map((part) => ['-ss', (duration * part).toFixed(2)]);
  const counted = new Map<number, number>();
  try {
    for (const seek of stretches) {
      const { stdout } = await runFfmpeg(engine, [...seek, ...inputArguments(file, engine.limits), ...unknown.flatMap(({ index }) => ['-map', `0:${index}`]),
        '-c', 'copy', ...(whole ? [] : ['-t', String(length)]), '-f', 'framecrc', 'pipe:1'], { signal, onProgress: () => undefined });
      for (const [place, packets] of readPackets(stdout.toString())) counted.set(place, (counted.get(place) ?? 0) + bytesIn(packets));
    }
  } catch { signal?.throwIfAborted(); return; }
  const seconds = whole ? duration : length * stretches.length;
  for (const [place, stream] of unknown.entries()) stream.bits = positive((counted.get(place) ?? 0) * 8 / seconds);
}

export async function readTracks(engine: MediaEngine, file: string, signal?: AbortSignal): Promise<SourceTracks> {
  const raw = engine.ffprobe ? await askFfprobe(engine, engine.ffprobe, file, signal) : await askFfmpeg(engine, file, signal);
  const { size: bytes } = await stat(file);
  const readable = ({ codec }: RawStream) => codec !== 'unknown' && codec !== 'none' && (engine.decodes?.has(codec) ?? true);
  const first = raw.streams.find((stream) => stream.type === 'video' && !stream.cover);
  const picture = first?.width && first.height && readable(first) ? first : undefined;
  const cover = raw.streams.find((stream) => stream.type === 'video' && stream.cover);
  const everySound = raw.streams.filter((stream) => stream.type === 'audio');
  const sounds = everySound.filter((stream) => stream.channels && readable(stream));
  const subtitles = raw.streams.filter((stream) => stream.type === 'subtitle' && textSubtitles.has(stream.codec));
  const duration = (raw.guessed ? undefined : raw.duration)
    ?? (picture || sounds.length ? await countDuration(engine, file, signal) : undefined) ?? raw.duration;
  if (duration) await fillRates(engine, file, bytes, duration, [...(picture ? [picture] : []), ...sounds], signal);
  const track = ({ index, codec, tags, bits, sampleRate }: RawStream): Track => ({ index, codec, bitsPerSecond: bits, sampleRate, title: tags.title ?? (plainHandler.test(tags.handler_name ?? '') ? undefined : tags.handler_name), language: tags.language === 'und' ? undefined : tags.language });
  const tags = { ...sounds[0]?.tags, ...raw.tags };
  const info: MediaInfo = {
    bytes, duration, audioTracks: sounds.length, soundLeftOut: everySound.length - sounds.length || undefined, pictureLeftOut: picture ? undefined : first?.codec, subtitles: subtitles.length, hasCover: !!cover,
    title: raw.tags.title ?? (picture ? undefined : tags.title), artist: tags.artist,
  };
  const [sound] = sounds;
  if (sound) info.audio = { codec: sound.codec, channels: sound.channels!, sampleRate: sound.sampleRate ?? 48_000, bitsPerSecond: sound.bits };
  if (picture) {
    const wide = Math.max(1, Math.round(picture.width! * (picture.pixelShape ?? 1)));
    const others = sounds.reduce((total, { bits }) => total + (bits ?? 128_000), 0);
    info.video = {
      width: picture.turned ? picture.height! : wide, height: picture.turned ? wide : picture.height!,
      codec: picture.codec, framesPerSecond: picture.rate,
      fastestFrames: picture.interlaced ? undefined : picture.fastest,
      bitsPerSecond: picture.bits ?? (duration ? positive(bytes * 8 / duration - others) : undefined),
      hdr: picture.transfer === 'smpte2084' || picture.transfer === 'arib-std-b67',
      bitDepth: Number(/p0?(9|10|12|14|16)(?:le|be)?$/.exec(picture.pixels ?? '')?.[1] ?? 8),
      interlaced: !!picture.interlaced,
      rgb: /^(gbr|rgb|bgr|argb|abgr|0rgb|0bgr|pal8|x2rgb|x2bgr)/.test(picture.pixels ?? '') || undefined,
    };
  }
  return { info, audio: sounds.map(track), subtitles: subtitles.map(track), cover: cover?.width && cover.height ? track(cover) : undefined, deepSound: !!sound?.deep };
}

export async function probeMedia(engine: MediaEngine, file: string, signal?: AbortSignal): Promise<MediaInfo> {
  return (await readTracks(engine, file, signal)).info;
}
