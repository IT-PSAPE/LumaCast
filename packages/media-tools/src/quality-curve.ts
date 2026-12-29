import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { keptDuration, levelForQuality, LOOKS_THE_SAME, scoreForQuality, videoBitsFor, type CurvePoint, type MediaInfo, type Part, type QualityCurve, type VideoExport } from '@lumacast/media-model';
import { planVideo, type VideoPlan } from './encoding';
import { inputArguments, runFfmpeg, type MediaEngine } from './engine';
import { MediaToolError } from './run';
import { bytesIn, cutSource, keptPart, movingBytes, pictureUntouched, readPackets, sourceBits, type Beginning, type Kept, type Packet } from './source';

export interface MeasureOptions {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  /** From `keptPart`, for the same choice. Left out, it is looked up first. */
  kept?: Kept;
}

/** Rough compression order. A codec further along needs less data for the same picture. */
const efficiency: Record<string, number> = { h264: 1, vp9: 2, hevc: 2, h265: 2, vvc: 4, av1: 3 };

/** True when this codec can match a source's picture within the source's own data rate. */
export function asEfficientAs(codec: string, source: string): boolean {
  return (efficiency[codec] ?? 0) >= (efficiency[source] ?? 0);
}

/** Spots across the video whose data rate is measured, and how many of them are also scored, at every level. */
const spotCount = 12;
const scoredCount = 3;
/** After this many milliseconds the remaining spots are skipped: someone is waiting to move a slider. */
const patience = 11_000;
/** Frames in one sample. Under about 30, what an encoder saves at the end of a clip hides what the video costs. */
const sampleFrames = { least: 15, usual: 30, most: 45 };
/** Seconds between whole pictures in the real export. */
const pictureInterval = 5;

interface Sample { start: number; length: number; scored: boolean; /** What the source spends there, when its packets are known. */ sourceRate?: number }

/**
 * Evenly spread, the scored ones first and the rest in an order that covers the whole video early. A spot far busier
 * than any scored one, going by the source, is scored too: it is where a level that suits the rest would show.
 */
function chooseSamples(parts: readonly Part[], speed: number, plan: VideoPlan, packets?: readonly Packet[]): Sample[] {
  const large = plan.size.width * plan.size.height / (1920 * 1080);
  const frames = Math.max(sampleFrames.least, Math.min(sampleFrames.most, sampleFrames.usual / large));
  const length = frames / plan.framesPerSecond * speed;
  const kept = sum(parts.map(({ start, end }) => end - start));
  if (kept <= length * scoredCount * 1.5) return parts.map(({ start, end }) => ({ start, length: end - start, scored: true }));
  const spots = Math.min(spotCount, Math.max(scoredCount, Math.floor(kept / length)));
  const samples = Array.from({ length: spots }, (_, spot): Sample => {
    const at = (kept - length) * (spot + 0.5) / spots;
    return { ...stretchAt(parts, at, length), scored: false, sourceRate: packets && rateAround(packets, at, length, kept) };
  });
  for (let index = 0; index < scoredCount; index += 1) samples[Math.floor((index + 0.5) * spots / scoredCount)]!.scored = true;
  const rate = ({ sourceRate = 0 }: Sample) => sourceRate;
  const busiest = samples.reduce((most, sample) => rate(sample) > rate(most) ? sample : most);
  if (rate(busiest) > 2 * Math.max(...samples.filter(({ scored }) => scored).map(rate))) busiest.scored = true;
  const covering = [...new Set(samples.map((_, index) => index * 5 % spots)), ...samples.keys()];
  return [...samples.filter(({ scored }) => scored), ...[...new Set(covering)].map((spot) => samples[spot]!).filter(({ scored }) => !scored)];
}

/** Where in the source a sample lies that starts `at` seconds into what is kept. It stays within one part. */
function stretchAt(parts: readonly Part[], at: number, length: number): { start: number; length: number } {
  let left = at;
  const part = parts.find(({ start, end }) => {
    if (left < end - start) return true;
    left -= end - start;
    return false;
  }) ?? parts.at(-1)!;
  return { start: Math.max(part.start, Math.min(part.start + left, part.end - length)), length: Math.min(length, part.end - part.start) };
}

/** Bits per second the source spends near one spot. */
function rateAround(packets: readonly Packet[], at: number, length: number, kept: number): number {
  const from = Math.max(0, at - 1);
  const to = Math.min(kept, at + length + 1);
  return movingBytes(packets.filter((packet) => packet.at >= from && packet.at < to)) * 8 / (to - from);
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: readonly number[]) => sum(values) / values.length;

/** Bits per second for whole pictures, which come at a steady pace, and for the frames between, which follow the action. */
interface Rate { whole: number; moving: number }

/** Data rate of the whole result, `seconds` long, going by one sample of it. */
function rateOf(sizes: readonly number[], sampleSeconds: number, seconds: number, looksAhead: boolean): Rate {
  if (sampleSeconds >= seconds * 0.99) return { whole: 0, moving: sum(sizes) * 8 / sampleSeconds };
  const [first = 0, ...rest] = sizes;
  // An encoder that looks ahead spends less on the last frames, because nothing after them builds on them.
  const counted = looksAhead ? rest.slice(0, Math.ceil(rest.length * 0.8)) : rest;
  // The sample opens with a whole picture, which the result only has every few seconds.
  const wholePictures = Math.ceil(seconds / pictureInterval) / seconds;
  return { whole: first * wholePictures * 8, moving: sum(counted) / Math.max(1, counted.length) * sizes.length / sampleSeconds * 8 };
}

type Metric = 'libvmaf' | 'xpsnr' | 'ssim';

/**
 * VMAF from the simpler figures, for an FFmpeg without it. Fitted to 72 encodes of six clips; between 85
 * and 100 it is usually within 4 points, and noisy footage comes out better than asked rather than worse.
 */
function asVmaf(metric: Metric, value: number): number {
  if (metric === 'libvmaf') return value;
  const slope = metric === 'xpsnr' ? 0.156 * Math.min(value, 60) - 7.829 : -0.737 * Math.log(Math.max(1e-4, 1 - value)) - 4.82;
  return Math.max(0, Math.min(99.5, 100.5 - Math.exp(-slope)));
}

async function readScores(folder: string, metric: Metric, name: string): Promise<number[]> {
  const text = await readFile(path.join(folder, `score${name}`), 'utf8');
  if (metric === 'libvmaf') return (JSON.parse(text) as { frames: { metrics: { vmaf: number } }[] }).frames.map((frame) => frame.metrics.vmaf);
  const pattern = metric === 'xpsnr' ? /XPSNR y: *(-?[\d.]+|inf)/g : / Y:([\d.]+)/g;
  return [...text.matchAll(pattern)].map((match) => match[1] === 'inf' ? 60 : Number(match[1]));
}

/** One figure for a whole clip that a few bad moments still pull down. */
function overall(scores: number[]): number {
  const sorted = [...scores].sort((a, b) => a - b);
  const harmonic = sorted.length / sum(sorted.map((score) => 1 / (score + 1))) - 1;
  return Math.min(harmonic, sorted[Math.floor(sorted.length * 0.05)]! + 5);
}

interface Trial { rates: Rate[]; scores: number[][]; sourceRate?: number }

/** What every trial in one measurement shares. */
interface Bench { engine: MediaEngine; file: string; info: MediaInfo; plan: VideoPlan; speed: number; seconds: number; metric?: Metric; weighSource: boolean; folder: string; begins: Beginning; signal?: AbortSignal }

/** Encodes one spot at the levels asked for. Only a scored one is compared with the source. */
async function trySample(bench: Bench, sample: Sample, levels: readonly number[], id: number): Promise<Trial> {
  const { engine, file, info, plan, speed, seconds, metric, weighSource, folder, signal } = bench;
  const cut = await cutSource(engine, file, info, sample.start, sample.length, signal, bench.begins);
  const filters = [...cut.picture, plan.filters].join(',');
  const run = (args: string[]) => runFfmpeg(engine, args, { signal, cwd: folder, onProgress: () => undefined });
  const names = levels.map((_, index) => `${id}-${index}`);

  // Every level in one go, so the source is read and filtered once.
  const together = Math.min(levels.length, engine.limits?.maxParallel ?? levels.length);
  for (let from = 0; from < levels.length; from += together) {
    const group = names.slice(from, from + together);
    await run(['-y', ...cut.input,
      '-filter_complex', `[0:V:0]${filters},split=${group.length}${group.map((name) => `[v${name}]`).join('')}`,
      ...group.flatMap((name, index) => ['-map', `[v${name}]`, ...plan.encode({ level: levels[from + index]! }), '-fps_mode', 'passthrough', '-f', 'matroska', `level${name}`])]);
  }

  const encoded = names.flatMap((name) => ['-f', 'matroska', '-i', `level${name}`]);
  const listing = await run([...encoded, ...names.flatMap((_, index) => ['-map', `${index}:v`]), '-c', 'copy', '-f', 'framecrc', 'pipe:1']);
  const packets = readPackets(listing.stdout.toString());
  const looksAhead = plan.encoder === 'libx264' || plan.encoder === 'libsvtav1';
  const rates = names.map((_, index) => rateOf((packets.get(index) ?? []).map(({ bytes }) => bytes), sample.length / speed, seconds, looksAhead));

  let scores: number[][] = [];
  if (metric && sample.scored) {
    // Frames are paired by number: Matroska rounds times to milliseconds, which would pair them one off.
    const { width, height } = plan.size;
    const fit = Math.min(1, 1920 / Math.max(width, height));
    const ready = `settb=1/30,setpts=N${fit < 1 ? `,scale=${Math.round(width * fit / 2) * 2}:${Math.round(height * fit / 2) * 2}:flags=bicubic` : ''}`
      + `,format=${plan.pixels.includes('10') ? 'yuv420p10le' : 'yuv420p'}`;
    const threads = engine.limits?.threads ?? 4;
    const option = (name: string) => metric === 'libvmaf' ? `libvmaf=n_threads=${threads}:n_subsample=4:log_fmt=json:log_path=score${name}` : `${metric}=stats_file=score${name}`;
    await run([...encoded, ...cut.input,
      '-filter_complex', [`[${names.length}:V:0]${filters},${ready},split=${names.length}${names.map((name) => `[s${name}]`).join('')}`,
        ...names.map((name, index) => `[${index}:v]${ready}[e${name}];[e${name}][s${name}]${option(name)}[o${name}]`)].join(';'),
      ...names.flatMap((name) => ['-map', `[o${name}]`]), '-f', 'null', '-']);
    scores = await Promise.all(names.map((name) => readScores(folder, metric, name)));
  }

  let { sourceRate } = sample;
  if (weighSource && sourceRate === undefined) {
    const { stdout } = await run(['-ss', Math.max(0, sample.start - 2).toFixed(3), '-t', (sample.length + 4).toFixed(3), ...inputArguments(file, engine.limits),
      '-map', '0:V:0', '-c', 'copy', '-f', 'framecrc', 'pipe:1']);
    const around = readPackets(stdout.toString()).get(0) ?? [];
    const times = around.map(({ at }) => at);
    const length = Math.max(...times) - Math.min(...times) + (around[0]?.seconds ?? 0);
    if (length > 0) sourceRate = bytesIn(around) * 8 / length;
  }
  return { rates, scores, sourceRate };
}

/** Typical figures for footage, when nothing can be measured. */
function ruleOfThumb(plan: VideoPlan): CurvePoint[] {
  const pixelRate = plan.size.width * plan.size.height * plan.framesPerSecond;
  const share = plan.codec === 'h264' ? 1 : plan.codec === 'av1' ? 0.55 : 0.7;
  const typical = [[0.2, 98], [0.085, 94], [0.03, 84], [0.009, 60]] as const;
  return typical.map(([bits, score], index) => ({ level: plan.levels[index]!, bitsPerSecond: bits * share * pixelRate, score }));
}

/** Three VMAF points under `LOOKS_THE_SAME`, about half of what people can tell apart. */
const HARDLY_WORSE = 66;

/**
 * Best first and always falling, then held to what the source itself takes. `copied` is for a picture that goes across
 * as it is at that rate. Any other has to be encoded again, and a source packed better than this encoder can manage
 * may then take more room, rather than look worse.
 */
function finish(plan: VideoPlan, points: CurvePoint[], measured: boolean, info: MediaInfo, source?: number, copied = false): QualityCurve {
  const falling: CurvePoint[] = [];
  for (const point of points) {
    const above = falling.at(-1);
    falling.push(above ? { level: point.level, bitsPerSecond: Math.min(point.bitsPerSecond, above.bitsPerSecond * 0.99), score: Math.min(point.score!, above.score! - 0.01) } : point);
  }
  const curve: QualityCurve = { encoder: plan.encoder, points: falling, measured };
  if (!source) return curve;
  const alreadySmall = videoBitsFor(curve, LOOKS_THE_SAME) >= source * 0.95;
  if (!asEfficientAs(plan.codec, info.video!.codec)) return { ...curve, alreadySmall };
  const limit = copied ? source : Math.max(source, videoBitsFor(curve, HARDLY_WORSE));
  const under = falling.findIndex((point) => point.bitsPerSecond <= limit);
  if (under === -1) curve.points = [{ level: levelForQuality(curve, LOOKS_THE_SAME), bitsPerSecond: limit, score: scoreForQuality(LOOKS_THE_SAME) }];
  else if (under > 0) {
    const above = falling[under - 1]!;
    const below = falling[under]!;
    const part = Math.log(limit / below.bitsPerSecond) / Math.log(above.bitsPerSecond / below.bitsPerSecond);
    const between = (low: number, high: number) => low + (high - low) * part;
    curve.points = [{ level: between(below.level, above.level), bitsPerSecond: limit, score: between(below.score!, above.score!) }, ...falling.slice(under)];
  }
  return { ...curve, alreadySmall };
}

/** Encodes a few short pieces of the kept part at a few levels, exactly as the export would, and scores them against the source. */
export async function measureVideo(engine: MediaEngine, file: string, info: MediaInfo, choice: VideoExport, options: MeasureOptions = {}): Promise<QualityCurve> {
  const { signal, onProgress } = options;
  signal?.throwIfAborted();
  if (!info.video) throw new MediaToolError('failed', 'The file has no picture.');
  const plan = planVideo(engine, info.video, choice);
  const { speed = 1, trim } = choice;
  const kept = info.duration ? keptDuration(trim, info.duration) : 0;
  if (kept <= 0) return finish(plan, ruleOfThumb(plan), false, info);
  const part = options.kept ?? await keptPart(engine, file, info, choice, signal);
  const limit = sourceBits(part, info, choice);
  const copied = pictureUntouched(info, choice, plan.codec);
  const samples = chooseSamples(part.pieces, speed, plan, part.packets);
  const metric = (['libvmaf', 'xpsnr', 'ssim'] as const).find((name) => engine.filters.has(name));
  // A few spots say little about a long film, but how much its own encoder spent on them against the whole does.
  const sourceBytes = part.packets ? movingBytes(part.packets) : part.pictureBytes;
  const weighSource = samples.length > 1 && !!sourceBytes;
  let done = 0;
  const steps = samples.reduce((total, { scored }) => total + (scored ? 5 : 1), 0);
  const step = (sample: Sample) => { done += sample.scored ? 5 : 1; onProgress?.(done / steps); };

  const folder = await mkdtemp(path.join(tmpdir(), 'media-measure-'));
  const bench: Bench = { engine, file, info, plan, speed, seconds: kept / speed, metric, weighSource, folder, begins: {}, signal };
  try {
    const started = performance.now();
    const trials: Trial[] = [];
    const scored = samples.filter((sample) => sample.scored);
    for (const [id, sample] of scored.entries()) { trials.push(await trySample(bench, sample, plan.levels, id)); step(sample); }

    // One level is enough for the other spots: busier footage costs about as much more at every level.
    const usual = 1;
    const quick: Trial[] = [];
    const waiting = samples.slice(scored.length);
    const worker = async () => {
      for (let sample = waiting.shift(); sample && performance.now() - started < patience; sample = waiting.shift()) {
        quick.push(await trySample(bench, sample, [plan.levels[usual]!], samples.indexOf(sample)));
        step(sample);
      }
    };
    // All of them end before the folder goes, even when one fails.
    const ended = await Promise.allSettled(Array.from({ length: Math.min(3, engine.limits?.maxParallel ?? 3) }, worker));
    for (const each of ended) if (each.status === 'rejected') throw each.reason;

    const all = [...trials, ...quick];
    const sources = all.flatMap(({ sourceRate }) => sourceRate ?? []);
    // Something short, like a change of slide, falls between the spots. The source shows how much of that there is.
    const most = part.packets ? 5 : 2;
    const heavier = weighSource && sources.length === all.length && mean(sources) > 0 ? Math.max(1 / most, Math.min(most, sourceBytes * 8 / kept / mean(sources))) : 1;
    const usually = [...trials.map(({ rates }) => rates[usual]!), ...quick.map(({ rates }) => rates[0]!)];
    const elsewhere = (kind: keyof Rate) => {
      const here = mean(trials.map(({ rates }) => rates[usual]![kind]));
      return here > 0 ? mean(usually.map((rate) => rate[kind])) / here : 1;
    };
    const scale: Rate = { whole: elsewhere('whole'), moving: elsewhere('moving') * heavier };
    const guesses = ruleOfThumb(plan);
    const pointFrom = (tried: Trial[], level: number, index: number): CurvePoint => ({
      level,
      bitsPerSecond: mean(tried.map(({ rates }) => rates[index]!.whole * scale.whole + rates[index]!.moving * scale.moving)),
      score: metric ? asVmaf(metric, overall(tried.flatMap(({ scores }) => scores[index]!))) : guesses[index]!.score,
    });
    const points = plan.levels.map((level, index) => pointFrom(trials, level, index));
    if (points.some(({ bitsPerSecond, score }) => !(bitsPerSecond > 0) || !Number.isFinite(score))) throw new MediaToolError('failed', 'The samples could not be measured.');
    const quality = choice.target.by === 'quality' ? choice.target.quality : LOOKS_THE_SAME;
    // Between two levels far apart the size is a poor guess, so the one the export would use is tried as well.
    for (let extra = 0; metric && extra < 3; extra += 1) {
      const level = Math.round(levelForQuality(finish(plan, points, true, info, limit, copied), quality));
      const rising = plan.levels[0]! < plan.levels.at(-1)!;
      const below = points.findIndex((point) => rising ? point.level >= level : point.level <= level);
      if (below < 1 || points[below]!.level === level || points[below - 1]!.bitsPerSecond <= points[below]!.bitsPerSecond * 4) break;
      const tried: Trial[] = [];
      for (const [index, sample] of scored.entries()) tried.push(await trySample(bench, sample, [level], samples.length + extra * scored.length + index));
      points.splice(below, 0, pointFrom(tried, level, 0));
    }
    onProgress?.(1);
    return finish(plan, points, true, info, limit, copied);
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof MediaToolError) || error.code === 'disk-full') throw error;
    return finish(plan, ruleOfThumb(plan), false, info, limit, copied);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
