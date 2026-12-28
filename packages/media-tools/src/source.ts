import { isWholeCrop, keepsAll, keptDuration, partsOf, type MediaExport, type MediaInfo, type Part, type VideoCodec, type VideoExport } from '@lumacast/media-model';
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
const shortStretch = 5;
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
  /** By the times the input gives: from when the picture is taken, and when its last one comes. */
  pictures?: { from: number; last: number };
}

/** What an export keeps of its source: one stretch, or several that become one. */
export interface Kept extends Cut {
  /** Each stretch by itself. */
  pieces: readonly (Cut & Part)[];
  /**
   * Another output, for runs that read past what is left out. Nothing is written meanwhile, which looks like a tool
   * that stopped. This one goes nowhere and tells how many of the `seconds` from the first stretch to the last have been read.
   */
  pace?: { args: string[]; seconds: number };
}

/** When a file's own times start. Found once, for every stretch taken from the file. */
export interface Beginning { at?: number }

/**
 * Finds a stretch by the times of its packets. FFmpeg's own `-ss` and `-t` drop everything up to the first frame
 * they can decode, so the picture on screen at the cut would be lost, and in MPEG-TS a good part after it as well.
 */
export async function cutSource(engine: MediaEngine, file: string, info: MediaInfo, start: number, seconds: number, signal?: AbortSignal, begins: Beginning = {}): Promise<Cut> {
  const { video } = info;
  const inputAt = (seek: number) => [...(seek ? ['-ss', seek.toFixed(4), '-noaccurate_seek'] : []), ...inputArguments(file, engine.limits)];
  const soundBetween = (from: number, to: number) => [`atrim=start=${from.toFixed(4)}:end=${to.toFixed(4)}`, `asetpts=PTS-${from.toFixed(4)}/TB`];
  if (!video) return { input: inputAt(start), picture: [], sound: soundBetween(0, seconds), between: [0, seconds] };

  // With the file's own times, because FFmpeg otherwise counts MPEG-TS from the first of whichever tracks are in use.
  const own = (seek: number) => ['-copyts', ...inputAt(seek)];
  let zero = begins.at ?? 0;
  // Copying starts at the first whole picture, so the listing shows where decoding can begin.
  const list = async (seek: number, until: number) => {
    const { stdout, log } = await runFfmpeg(engine, ['-v', 'info', ...own(seek), '-map', '0:V:0', '-c', 'copy', '-t', (zero + until).toFixed(3), '-f', 'framecrc', 'pipe:1'], { signal, onProgress: () => undefined });
    zero = begins.at = Number(/Duration: .*, start: (-?[\d.]+)/.exec(log)?.[1] ?? 0);
    return readPackets(stdout.toString()).get(0) ?? [];
  };

  if (begins.at === undefined) await list(0, 0);
  const small = (from: number) => info.bytes * (start - from + seconds) / (info.duration ?? 1) < readable;
  // A short stretch is listed whole while looking for its first picture.
  const short = seconds <= shortStretch && small(start);
  let listed: Packet[] | undefined;
  let seek = start;
  for (const back of stepsBack) {
    seek = Math.max(0, start - back);
    listed = undefined;
    if (!seek) break;
    const near = await list(seek, start + (short ? seconds : 0) + 0.5);
    if (short) listed = near;
    const openings = near.filter(({ at, whole }) => whole && at <= zero + start + 0.001);
    // Some encoders renew the picture a strip at a time and mark where that begins, with a packet hardly larger than
    // the rest. The picture is then only complete at the next such place.
    const others = near.filter(({ at, whole }) => !whole && at < zero + start + 0.5);
    const inStrips = openings.length > 0 && openings.at(-1)!.bytes < 3 * bytesIn(others) / others.length;
    if (openings.length > (inStrips ? 1 : 0)) break;
  }
  const from = zero + start;
  const to = from + seconds;
  // A picture shown for longer than a second is held like any other.
  const framesPerSecond = Math.max(1, video.framesPerSecond ?? 30);
  const cut: Cut = { input: own(seek), picture: [], sound: soundBetween(from, to), between: [from, to] };

  const all = small(seek);
  let packets = (all ? listed : undefined) ?? await list(seek, start + (all ? seconds : 0) + 0.5);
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
  cut.pictures = { from: first, last: all ? last : to };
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

/** The tracks with no sound in anything that is kept. */
export async function silentTracks(engine: MediaEngine, { pieces }: Kept, tracks: readonly number[], signal?: AbortSignal): Promise<number[]> {
  let silent = [...tracks];
  for (const piece of pieces) silent = await silentIn(engine, piece, silent, signal);
  return silent;
}

async function silentIn(engine: MediaEngine, { input, between }: Cut, tracks: readonly number[], signal?: AbortSignal): Promise<number[]> {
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
export async function keptPart(engine: MediaEngine, file: string, info: MediaInfo, { trim }: MediaExport, signal?: AbortSignal): Promise<Kept> {
  const parts = joinTouching(partsOf(trim, info.duration!));
  const pieces: (Cut & Part)[] = [];
  for (const part of parts) {
    const cut = keepsAll(trim, info.duration!) ? await wholeSource(engine, file, info, signal) : await cutSource(engine, file, info, part.start, part.end - part.start, signal);
    pieces.push({ ...cut, ...part });
  }
  return pieces.length === 1 ? { ...pieces[0]!, pieces } : joinPieces(pieces, info);
}

/** A split alone leaves nothing out, so both sides are read as one. */
function joinTouching(parts: readonly Part[]): Part[] {
  const joined: Part[] = [];
  for (const part of parts) {
    const last = joined.at(-1);
    if (last && part.start - last.end < 0.001) last.end = part.end;
    else joined.push({ ...part });
  }
  return joined;
}

/**
 * Several stretches read in one go, with what lies between them dropped. An input for each would seek past that, but
 * FFmpeg then reads them all at once and keeps the later ones in memory, which took 8 GB for a few minutes of 720p.
 */
function joinPieces(pieces: readonly (Cut & Part)[], info: MediaInfo): Kept {
  const [opening] = pieces as [Cut & Part];
  const seconds = pieces.reduce((sum, { start, end }) => sum + end - start, 0);
  let offset = 0;
  let before = -Infinity;
  const placed = pieces.map((piece) => {
    // Without a picture the input starts at the first stretch, and its times with it.
    const [from, to] = info.video ? piece.between! : [piece.start - opening.start, piece.end - opening.start];
    // A picture that stayed up since the stretch before is already there.
    const shown = Math.max(before, piece.pictures?.from ?? from);
    const last = piece.pictures?.last ?? -Infinity;
    // Left out when nothing new is shown in this stretch.
    const place = { from, to, shown, offset, last: last >= shown ? offset + Math.max(0, last - from) : undefined };
    offset += to - from;
    before = to - 0.0005;
    return place;
  });
  type Place = typeof placed[number];
  const fixed = (time: number) => time.toFixed(4);
  const taken = (begin: (place: Place) => number) => placed.map((place) => `gte(t,${fixed(begin(place))})*lt(t,${fixed(place.to - 0.0005)})`).join('+');
  const moved = placed.reduceRight((rest, { from, to, offset: at }, index) => {
    const here = `${fixed(at)}/TB+max(PTS-${fixed(from)}/TB,0)`;
    return index === placed.length - 1 ? here : `if(lt(T,${fixed(to - 0.0005)}),${here},${rest})`;
  }, '');
  const { to } = placed.at(-1)!;
  const last = placed.flatMap((place) => place.last ?? []).at(-1);
  const framesPerSecond = Math.max(1, info.video?.framesPerSecond ?? 30);
  // Dropping alone would read on to the end of the file, however far that is.
  const ending = `end=${fixed(to)}`;
  let picture = [`trim=${ending}`, `select='${taken(({ shown }) => shown)}'`, `setpts='${moved}'`];
  if (last === undefined) {
    // The picture starts after all of this, so its first one is shown throughout.
    picture = [...opening.picture.slice(0, -1), `setpts='if(N,${fixed(seconds - 1 / framesPerSecond)}/TB,0)'`];
  } else if (seconds - last > 1.5 / framesPerSecond) {
    picture.push('tpad=stop=1:stop_mode=clone', `setpts='if(gt(T,${fixed(last + 0.001)}),${fixed(seconds - 1 / framesPerSecond)}/TB,PTS)'`);
  }
  let packets: Packet[] | undefined = [];
  for (const [index, piece] of pieces.entries()) packets = piece.packets && packets?.concat(piece.packets.map((packet) => ({ ...packet, at: packet.at + placed[index]!.offset })));
  return {
    pieces, input: opening.input, packets,
    picture: info.video ? picture : [],
    // In small steps, because sound can only be dropped by the block.
    sound: [`atrim=${ending}`, 'asetnsamples=n=64:p=0', `aselect='${taken(({ from }) => from)}'`, `asetpts='${moved}'`],
    between: [placed[0]!.from, to],
    pictureBytes: pieces.every(({ pictureBytes }) => pictureBytes !== undefined) ? pieces.reduce((sum, { pictureBytes }) => sum + pictureBytes!, 0) : undefined,
    pace: { args: ['-map', info.video ? '0:V:0' : '0:a:0', '-c', 'copy', '-t', fixed(to), '-f', 'null', '-'], seconds: to - placed[0]!.from },
  };
}

async function wholeSource(engine: MediaEngine, file: string, info: MediaInfo, signal?: AbortSignal): Promise<Cut> {
  const bits = info.video?.bitsPerSecond;
  let packets: Packet[] | undefined;
  if (bits && info.bytes <= quicklyRead) {
    const { stdout } = await runFfmpeg(engine, [...inputArguments(file, engine.limits), '-map', '0:V:0', '-c', 'copy', '-f', 'framecrc', 'pipe:1'], { signal, onProgress: () => undefined });
    packets = readPackets(stdout.toString()).get(0);
  }
  return { input: inputArguments(file, engine.limits), picture: [], sound: [], pictureBytes: bits && bits * info.duration! / 8, packets };
}

/** The picture could go across as it is: same codec, and nothing about it changes. */
export function pictureUntouched(info: MediaInfo, choice: VideoExport, codec: VideoCodec): boolean {
  const video = info.video!;
  const { framing, resolution, framesPerSecond, trim, speed } = choice;
  return !choice.apart && (video.codec === 'hevc' ? 'h265' : video.codec) === codec && (speed ?? 1) === 1
    && keepsAll(trim, info.duration!)
    && isWholeCrop(framing.crop, video) && !framing.rotation && !framing.mirrored
    && (resolution ?? Infinity) >= Math.min(video.width, video.height)
    && (framesPerSecond ?? Infinity) >= Math.max(video.framesPerSecond ?? 0, video.fastestFrames ?? 0) * 0.995
    && !video.interlaced && !video.rgb && (!video.hdr || choice.colour === 'keep') && (codec !== 'h264' || video.bitDepth === 8);
}

/** Bits per second of the result that would hold the source's own picture. */
export function sourceBits(cut: Cut, info: MediaInfo, { trim, speed = 1 }: VideoExport): number | undefined {
  return cut.pictureBytes && cut.pictureBytes * 8 / keptDuration(trim, info.duration!) * speed;
}
