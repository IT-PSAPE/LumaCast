import { isWholeCrop, keptDuration, type MediaExport, type MediaInfo, type VideoCodec, type VideoExport } from '@lumacast/media-model';
import { inputArguments, runFfmpeg, type MediaEngine } from './engine';

export interface Packet { at: number; seconds: number; bytes: number; whole: boolean }

/** The packets of each stream in a `framecrc` listing, in the order they are stored. */
export function readPackets(listing: string): Map<number, Packet[]> {
  const bases = new Map([...listing.matchAll(/^#tb (\d+): (\d+)\/(\d+)/gm)].map((match) => [Number(match[1]), Number(match[2]) / Number(match[3])]));
  const streams = new Map<number, Packet[]>();
  for (const line of listing.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [index, dts, pts, duration, bytes] = line.split(',', 5).map(Number) as [number, number, number, number, number];
    const base = bases.get(index) ?? 0;
    // Some old files only have the time a frame is decoded.
    const packet = { at: (pts < -1e18 ? dts : pts) * base, seconds: duration * base, bytes, whole: !line.includes('F=0x') };
    const stream = streams.get(index);
    if (stream) stream.push(packet); else streams.set(index, [packet]);
  }
  return streams;
}

export const bytesIn = (packets: readonly Packet[]) => packets.reduce((total, { bytes }) => total + bytes, 0);

/** Bytes that follow the action. Whole pictures come at each encoder's own pace, unless there is nothing else. */
export function movingBytes(packets: readonly Packet[]): number {
  const between = packets.filter(({ whole }) => !whole);
  return bytesIn(between.length > packets.length / 2 ? between : packets);
}

/** Reading a file this large only to add up its packets takes too long. */
const readable = 2e9;
/** Up to this size, reading all of it is hardly noticed. */
const quicklyRead = 300e6;
/** How far before a cut to start reading. A file with an index lands on the right picture at once; others are searched. */
const stepsBack = [0, 2, 8, 32, 128, Infinity];

/** One stretch of a file, ready to decode. */
export interface Cut {
  /** Input arguments. Reading may start well before the stretch; the filters take out what comes before and after. */
  input: string[];
  /** Go in front of every other filter. Afterwards the stretch starts at 0. */
  picture: string[];
  sound: string[];
  /** Where the stretch starts and ends by the times the input gives. Left out for a whole file. */
  between?: [from: number, to: number];
  /** Bytes the source spends on the picture in this stretch. Unknown for a very long one. */
  pictureBytes?: number;
  /** The picture's packets, timed from the start of the stretch. Unknown for a large file. */
  packets?: Packet[];
}

/**
 * Finds a stretch by the times of its packets. FFmpeg's own `-ss` and `-t` drop everything up to the first frame
 * they can decode, so the picture on screen at the cut would be lost, and in MPEG-TS a good part after it as well.
 */
export async function cutSource(engine: MediaEngine, file: string, info: MediaInfo, start: number, seconds: number, signal?: AbortSignal): Promise<Cut> {
  const { video } = info;
  const inputAt = (seek: number) => [...(seek ? ['-ss', seek.toFixed(4), '-noaccurate_seek'] : []), ...inputArguments(file, engine.limits)];
  const soundBetween = (from: number, to: number) => [`atrim=start=${from.toFixed(4)}:end=${to.toFixed(4)}`, `asetpts=PTS-${from.toFixed(4)}/TB`];
  if (!video) return { input: inputAt(start), picture: [], sound: soundBetween(0, seconds), between: [0, seconds] };

  // With the file's own times, because FFmpeg otherwise counts MPEG-TS from the first of whichever tracks are in use.
  const own = (seek: number) => ['-copyts', ...inputAt(seek)];
  let zero = 0;
  // Copying starts at the first whole picture, so the listing shows where decoding can begin.
  const list = async (seek: number, until: number) => {
    const { stdout, log } = await runFfmpeg(engine, ['-v', 'info', ...own(seek), '-map', '0:V:0', '-c', 'copy', '-t', (zero + until).toFixed(3), '-f', 'framecrc', 'pipe:1'], { signal, onProgress: () => undefined });
    zero = Number(/Duration: .*, start: (-?[\d.]+)/.exec(log)?.[1] ?? 0);
    return readPackets(stdout.toString()).get(0) ?? [];
  };

  await list(0, 0);
  let seek = start;
  for (const back of stepsBack) {
    seek = Math.max(0, start - back);
    if (!seek) break;
    const near = await list(seek, start + 0.5);
    const openings = near.filter(({ at, whole }) => whole && at <= zero + start + 0.001);
    // Some encoders renew the picture a strip at a time and mark where that begins, with a packet hardly larger than
    // the rest. The picture is then only complete at the next such place.
    const others = near.filter(({ whole }) => !whole);
    const inStrips = openings.length > 0 && openings.at(-1)!.bytes < 3 * bytesIn(others) / others.length;
    if (openings.length > (inStrips ? 1 : 0)) break;
  }
  const from = zero + start;
  const to = from + seconds;
  // A picture shown for longer than a second is held like any other.
  const framesPerSecond = Math.max(1, video.framesPerSecond ?? 30);
  const cut: Cut = { input: own(seek), picture: [], sound: soundBetween(from, to), between: [from, to] };

  const all = info.bytes * (start - seek + seconds) / (info.duration ?? 1) < readable;
  let packets = await list(seek, start + (all ? seconds : 0) + 0.5);
  if (!packets.some(({ at }) => at < to)) {
    // The picture starts after this stretch, so its first one is shown throughout.
    if (!packets.length) packets = await list(seek, info.duration!);
    const opening = Math.min(...packets.map(({ at }) => at));
    if (Number.isFinite(opening)) {
      const picture = packets.filter(({ at }) => at === opening);
      cut.picture = [`trim=start=${(opening - 0.0015).toFixed(4)}:end=${(opening + 0.0015).toFixed(4)}`,
        'tpad=stop=1:stop_mode=clone', `setpts='if(N,${(seconds - 1 / framesPerSecond).toFixed(4)}/TB,0)'`];
      return { ...cut, pictureBytes: bytesIn(picture), packets: picture.map((packet) => ({ ...packet, at: 0 })) };
    }
  }
  const times = packets.map(({ at }) => at);
  const shown = times.reduce((latest, at) => at <= from + 0.001 && at > latest ? at : latest, -Infinity);
  const last = times.reduce((latest, at) => at < to - 0.002 && at > latest ? at : latest, -Infinity);
  // Interlaced video can have a packet for each half of a frame, and only the first half's time counts.
  const first = Number.isFinite(shown) ? shown - (video.interlaced ? 0.6 / framesPerSecond : 0.0015) : from;
  cut.picture = [
    `trim=start=${first.toFixed(4)}:end=${(to - 0.0005).toFixed(4)}`,
    `setpts='max(PTS-${from.toFixed(4)}/TB,0)'`,
  ];
  if (!all) return cut;
  if (last > -Infinity && to - last > 1.5 / framesPerSecond) {
    // The last picture stays up for a while, so it is shown again where the stretch ends.
    cut.picture.push('tpad=stop=1:stop_mode=clone', `setpts='if(gt(T,${(Math.max(0, last - from) + 0.001).toFixed(4)}),${(seconds - 1 / framesPerSecond).toFixed(4)}/TB,PTS)'`);
  }
  // The result has to open with a whole picture too, so the one this stretch builds on counts.
  const opening = packets.filter(({ at, whole }) => whole && at <= from + 0.001).at(-1);
  const inside = packets.filter((packet) => packet.at >= first && packet.at < to);
  cut.pictureBytes = bytesIn(inside) + (opening && !inside.includes(opening) ? opening.bytes : 0);
  cut.packets = inside.map((packet) => ({ ...packet, at: packet.at - from }));
  return cut;
}

/** The tracks with no sound inside the stretch. */
export async function silentTracks(engine: MediaEngine, { input, between }: Cut, tracks: readonly number[], signal?: AbortSignal): Promise<number[]> {
  if (!between || !tracks.length) return [];
  const [from, to] = between;
  let silent = [...tracks];
  // The first seconds nearly always settle it.
  for (const until of [Math.min(to, from + 2), to]) {
    const { stdout } = await runFfmpeg(engine, [...input, ...silent.flatMap((index) => ['-map', `0:${index}`]), '-c', 'copy', '-t', until.toFixed(3), '-f', 'framecrc', 'pipe:1'],
      { signal, onProgress: () => undefined });
    const heard = readPackets(stdout.toString());
    silent = silent.filter((_, place) => !heard.get(place)?.some(({ at, seconds }) => at + seconds > from + 0.03 && at < to - 0.005));
    if (!silent.length) break;
  }
  return silent;
}

/** What an export keeps of its source. */
export async function keptPart(engine: MediaEngine, file: string, info: MediaInfo, { trim }: MediaExport, signal?: AbortSignal): Promise<Cut> {
  const start = Math.max(0, trim.start);
  const kept = keptDuration(trim, info.duration!);
  if (start > 0 || start + kept < info.duration! - 0.001) return cutSource(engine, file, info, start, kept, signal);
  const bits = info.video?.bitsPerSecond;
  let packets: Packet[] | undefined;
  if (bits && info.bytes <= quicklyRead) {
    const { stdout } = await runFfmpeg(engine, [...inputArguments(file, engine.limits), '-map', '0:V:0', '-c', 'copy', '-f', 'framecrc', 'pipe:1'], { signal, onProgress: () => undefined });
    packets = readPackets(stdout.toString()).get(0);
  }
  return { input: inputArguments(file, engine.limits), picture: [], sound: [], pictureBytes: bits && bits * kept / 8, packets };
}

/** The picture could go across as it is: same codec, and nothing about it changes. */
export function pictureUntouched(info: MediaInfo, choice: VideoExport, codec: VideoCodec): boolean {
  const video = info.video!;
  const { framing, resolution, framesPerSecond, trim, speed } = choice;
  return (video.codec === 'hevc' ? 'h265' : video.codec) === codec && (speed ?? 1) === 1
    && Math.abs(keptDuration(trim, info.duration!) - info.duration!) < 0.001
    && isWholeCrop(framing.crop, video) && !framing.rotation && !framing.mirrored
    && (resolution ?? Infinity) >= Math.min(video.width, video.height)
    && (framesPerSecond ?? Infinity) >= Math.max(video.framesPerSecond ?? 0, video.fastestFrames ?? 0) * 0.995
    && !video.interlaced && !video.rgb && (!video.hdr || choice.colour === 'keep') && (codec !== 'h264' || video.bitDepth === 8);
}

/** Bits per second of the result that would hold the source's own picture. */
export function sourceBits(cut: Cut, info: MediaInfo, { trim, speed = 1 }: VideoExport): number | undefined {
  return cut.pictureBytes && cut.pictureBytes * 8 / keptDuration(trim, info.duration!) * speed;
}
