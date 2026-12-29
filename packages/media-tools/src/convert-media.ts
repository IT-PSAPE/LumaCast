import { access, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  audioRates, containerBits, holdsCover, isLossless, keepsAll, keptDuration, levelForQuality, LOOKS_THE_SAME, qualityForBytes, soundRate, videoBitsFor,
  type AudioExport, type MediaExport, type MediaInfo, type QualityCurve, type VideoExport,
} from '@lumacast/media-model';
import { planVideo, type VideoPlan } from './encoding';
import { inputArguments, pickAudioEncoder, runFfmpeg, type MediaEngine } from './engine';
import { readTracks, type SourceTracks, type Track } from './probe';
import { asEfficientAs, measureVideo } from './quality-curve';
import { MediaToolError } from './run';
import { bytesIn, keptPart, pictureUntouched, readPackets, silentTracks, sourceBits, type Kept } from './source';

export interface ConvertOptions {
  /** From `measureVideo`, with the same settings. Left out, it is measured first. */
  curve?: QualityCurve;
  /** From `readTracks`, where `info` comes from as well. Left out, the file is read again. */
  tracks?: SourceTracks;
  signal?: AbortSignal;
  /** 0 to 1 for the whole job. */
  onProgress?: (fraction: number) => void;
}

const muxers: Record<MediaExport['format'], string> = {
  mp4: 'mp4', mov: 'mov', mkv: 'matroska', webm: 'webm',
  mp3: 'mp3', m4a: 'ipod', wav: 'wav', flac: 'flac', ogg: 'ogg', opus: 'opus', aiff: 'aiff',
};
const leastPicture = 64;
const attempts = 7;
/** Part of a typed size that has to be used before another attempt is not worth the wait. */
const closeEnough = 0.95;
/** Encoders refuse lower rates than this, or ignore them. */
const leastRate = 8000;

/** Everything the steps of one job share. */
interface Job<T extends MediaExport> {
  engine: MediaEngine;
  source: string;
  destination: string;
  info: MediaInfo;
  tracks: SourceTracks;
  choice: T;
  /** Length of the result in seconds. */
  seconds: number;
  /** The kept part of the source. Its filters come first in every chain. */
  cut: Kept;
  /** For pass logs and subtitles. Removed afterwards. */
  folder: string;
  signal?: AbortSignal;
  /** Runs FFmpeg as the next `share` of what is left of the progress bar. */
  run(args: string[], share: number): Promise<string>;
  /** The same for a run that reads the kept part. */
  runKept(args: string[], share: number): Promise<string>;
}

function progressBar(report?: (fraction: number) => void) {
  let reached = 0;
  const show = (fraction: number) => {
    const next = Math.min(1, fraction);
    if (next > reached) { reached = next; report?.(next); }
  };
  return {
    show,
    /** Maps one step's own 0 to 1 onto the next `share` of what is left. */
    step(share: number) {
      const from = reached;
      return (fraction: number) => show(from + (1 - from) * share * Math.min(1, fraction));
    },
  };
}

const speedOf = (choice: MediaExport) => choice.speed ?? 1;

/** Tempo changes keep the pitch. One step halves the speed at most. */
function tempo(speed: number): string[] {
  const steps: string[] = [];
  let left = speed;
  while (left < 0.5) { steps.push('atempo=0.5'); left /= 0.5; }
  if (left !== 1) steps.push(`atempo=${left}`);
  return steps;
}

/** Gaps and a late start become silence, so sound stays with the picture through everything after. */
const inStep = 'aresample=async=1:min_hard_comp=0.01:first_pts=0';

/**
 * Slowed sound comes out early by a part of the filter's window that grows with every step: more for isolated words
 * than for a steady bed. This lies between what the two were measured at, nearer to the words, because sound that is
 * early is noticed sooner than sound that is late.
 */
function earliness(speed: number, sampleRate: number): number {
  const window = 2 ** Math.ceil(Math.log2(sampleRate / 24)) / sampleRate;
  let early = 0;
  let left = speed;
  while (left < 1) {
    const step = Math.max(0.5, left);
    early = early / step + window * (0.6 / step - 0.3);
    left /= step;
  }
  return early;
}

/** A new speed at the same pitch, in step with the picture and as long as it. */
function atSpeed(job: Job<MediaExport>, sampleRate = 48_000): string[] {
  const speed = speedOf(job.choice);
  if (speed >= 1) return tempo(speed);
  return [...tempo(speed), `asetpts=PTS+${earliness(speed, sampleRate).toFixed(4)}/TB`, inStep, `atrim=end=${job.seconds.toFixed(4)}`];
}

const loudness = 'loudnorm=I=-16:TP=-1.5';

/** Even loudness needs one listen first; adjusting on the fly pumps the volume up and down. */
async function measureLoudness(job: Job<MediaExport>, { index, sampleRate }: Track): Promise<string | undefined> {
  const log = await job.runKept(['-v', 'info', ...job.cut.input, '-map', `0:${index}`, '-af',
    [...job.cut.sound, inStep, ...atSpeed(job, sampleRate), `${loudness}:print_format=json`].join(','), '-f', 'null', '-'], 0.1);
  const found = /\{[^{}]*"input_i"[^{}]*\}/.exec(log);
  if (!found) return undefined;
  const heard = JSON.parse(found[0]) as Record<'input_i' | 'input_tp' | 'input_lra' | 'input_thresh' | 'target_offset', string>;
  // Silence has no loudness to even out.
  if (!(Number(heard.input_i) > -70)) return undefined;
  const range = Math.min(50, Math.max(11, Math.ceil(Number(heard.input_lra))));
  return `${loudness}:LRA=${range}:measured_I=${heard.input_i}:measured_TP=${heard.input_tp}:measured_LRA=${heard.input_lra}`
    + `:measured_thresh=${heard.input_thresh}:offset=${heard.target_offset}:linear=true`;
}

function soundFilters(job: Job<MediaExport>, { sampleRate }: Track, even?: string): string {
  const { gain = 0, fadeIn = 0, fadeOut = 0 } = job.choice.sound;
  return [
    ...job.cut.sound, inStep, ...atSpeed(job, sampleRate), ...(even ? [even] : []),
    ...(gain ? [`volume=${gain}dB`] : []), ...(gain > 0 ? ['alimiter=limit=0.95:level=false'] : []),
    ...(fadeIn > 0 ? [`afade=t=in:st=0:d=${Math.min(fadeIn, job.seconds)}`] : []),
    ...(fadeOut > 0 ? [`afade=t=out:st=${Math.max(0, job.seconds - fadeOut).toFixed(3)}:d=${Math.min(fadeOut, job.seconds)}`] : []),
    // Not next to a picture: FFmpeg can then wait for itself forever.
    ...(job.cut.sound.length && job.choice.kind === 'audio' ? [`apad=whole_dur=${job.seconds.toFixed(4)}`] : []),
  ].join(',');
}

function soundShape(job: Job<MediaExport>): string[] {
  const { audio, format } = job.choice;
  const from = job.info.audio;
  // loudnorm works at 192 kHz and would leave the result there.
  const rate = audio.sampleRate ?? (audio.evenLoudness ? Math.min(48_000, from?.sampleRate ?? 48_000) : undefined);
  const holdsSurround = isLossless(format) || format === 'mp4' || format === 'mov' || format === 'mkv';
  const channels = audio.channels ?? ((from?.channels ?? 2) > 2 && !holdsSurround ? 2 : undefined);
  return [...(rate ? ['-ar', String(rate)] : []), ...(channels ? ['-ac', String(channels)] : [])];
}

const soundEdited = ({ sound, audio, trim, speed }: MediaExport, info: MediaInfo) => !!(sound.gain || sound.fadeIn || sound.fadeOut || audio.evenLoudness
  || (speed ?? 1) !== 1 || !keepsAll(trim, info.duration!)
  || (audio.channels && audio.channels !== info.audio?.channels) || (audio.sampleRate && audio.sampleRate !== info.audio?.sampleRate));

/** Untouched sound that is already small enough goes across as it is. Encoding it again could only lose something. */
function canCopySound({ choice, info, tracks }: Job<MediaExport>, codec: string, kilobits: readonly number[]): boolean {
  return !soundEdited(choice, info)
    && kilobits.every((rate, place) => tracks.audio[place]!.codec === codec && (tracks.audio[place]!.bitsPerSecond ?? Infinity) <= rate * 1050);
}

/** What does not depend on how hard the picture is compressed: every sound track, subtitles and details. */
async function prepareRest(job: Job<VideoExport>, kilobits: readonly number[]): Promise<string[]> {
  const { choice, tracks, info, engine, folder } = job;
  const { format } = choice;
  const args: string[] = [];
  const inputs: string[] = [];
  const encoder = pickAudioEncoder(engine, format);
  if (tracks.audio.length && !encoder) throw new MediaToolError('failed', 'This FFmpeg cannot write sound in that format.');
  const copy = canCopySound(job, format === 'webm' ? 'opus' : 'aac', kilobits);
  // A track without any sound in this part still has to be written, so silence takes its place.
  const silent = await silentTracks(engine, job.cut, tracks.audio.map(({ index }) => index), job.signal);
  let extra = 0;
  for (const [place, track] of tracks.audio.entries()) {
    const { index, title, language } = track;
    if (silent.includes(index)) {
      inputs.push('-f', 'lavfi', '-t', job.seconds.toFixed(4), '-i', 'anullsrc=r=48000:cl=stereo');
      extra += 1;
      args.push('-map', `${extra}:0`);
    } else args.push('-map', `0:${index}`);
    if (!copy && !silent.includes(index)) args.push(`-filter:a:${place}`, soundFilters(job, track, choice.audio.evenLoudness ? await measureLoudness(job, track) : undefined));
    // MP4 and MOV have no title for a track; players show the handler's name.
    if (title) args.push(`-metadata:s:a:${place}`, `title=${title}`, `-metadata:s:a:${place}`, `handler_name=${title}`);
    if (language) args.push(`-metadata:s:a:${place}`, `language=${language}`);
  }
  if (tracks.audio.length) args.push(...(copy ? ['-c:a', 'copy'] : ['-c:a', encoder!, ...kilobits.flatMap((rate, place) => [`-b:a:${place}`, `${rate}k`]), ...steadyRate(encoder!), ...soundShape(job)]));

  if (choice.keepSubtitles) {
    const speed = speedOf(choice);
    for (const [place, { index, codec, language }] of tracks.subtitles.entries()) {
      const rewritten = speed !== 1 || job.cut.sound.length > 0;
      if (rewritten) {
        // FFmpeg has no filter for the times of text, so they are rewritten here.
        const { pieces } = job.cut;
        const file = path.join(folder, `subtitles${place}.srt`);
        await job.run([...inputArguments(job.source, engine.limits), '-map', `0:${index}`, '-t', String(pieces.at(-1)!.end), '-f', 'srt', file], 0.02);
        const words = await readFile(file, 'utf8');
        let before = 0;
        const text = pieces.map(({ start, end }) => {
          const length = (end - start) / speed;
          const here = retime(words, speed, start, length, before);
          before += length;
          return here;
        }).filter(Boolean).join('\n');
        if (!text) continue;
        await writeFile(file, text);
        inputs.push('-f', 'srt', '-i', file);
        extra += 1;
        args.push('-map', `${extra}:0`);
      } else args.push('-map', `0:${index}`);
      const written = args.filter((arg) => arg.startsWith('-c:s:')).length;
      const keepAsIs = format === 'mkv' && !rewritten && codec !== 'mov_text';
      args.push(`-c:s:${written}`, format === 'webm' ? 'webvtt' : format === 'mkv' ? (keepAsIs ? 'copy' : 'srt') : 'mov_text');
      if (language) args.push(`-metadata:s:s:${written}`, `language=${language}`);
    }
  }
  const whole = !soundEdited({ ...choice, sound: {}, audio: {} }, info);
  args.push('-map_metadata', choice.keepDetails ? '0' : '-1', '-map_chapters', choice.keepDetails && whole ? '0' : '-1');
  if (format === 'mp4' || format === 'mov') args.push('-movflags', `+faststart${choice.keepDetails ? '+use_metadata_tags' : ''}`);
  return [...inputs, ...args, '-f', muxers[format]];
}

const timeInText = /(\d+):(\d\d):(\d\d),(\d{3})/g;

/**
 * Subtitles for the part from `from`, `length` seconds long once its speed has changed, with `before` seconds of the
 * result ahead of it. Empty when no words are left.
 */
export function retime(subtitles: string, speed: number, from = 0, length = Infinity, before = 0): string {
  const read = ([, hours, minutes, seconds, thousandths]: RegExpMatchArray) =>
    ((Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000 + Number(thousandths) - from * 1000) / speed;
  const write = (time: number) => {
    const at = Math.round(before * 1000 + Math.min(Math.max(0, time), length * 1000));
    const part = (size: number, limit: number, digits: number) => String(Math.floor(at / size) % limit).padStart(digits, '0');
    return `${part(3_600_000, 1e9, 2)}:${part(60_000, 60, 2)}:${part(1000, 60, 2)},${part(1, 1000, 3)}`;
  };
  return subtitles.replace(/\r\n/g, '\n').split(/\n\n+(?=\d+\n\d+:)/).flatMap((block) => {
    const lines = block.trim().split('\n');
    const place = lines.findIndex((line) => line.includes('-->'));
    const [begins, ends] = [...(lines[place] ?? '').matchAll(timeInText)].map(read);
    if (begins === undefined || ends === undefined || ends <= 0 || begins >= length * 1000) return [];
    lines[place] = `${write(begins)} --> ${write(ends)}`;
    return [`${lines.join('\n')}\n`];
  }).join('\n');
}

interface Fit {
  /** The result may not be larger than this. */
  bytes: number;
  /** Bits per second to begin with. */
  start: number;
  /** Lower than this the encoder does not go. */
  least: number;
  /** More than this is wasted on the source. */
  most: number;
  /** Nothing below this is kept while this may still fit. */
  floor?: number;
  /** The nearest rate the encoder can tell apart. */
  nearest?(bits: number): number;
  /** For a picture that can be made smaller when even the least it takes is too much. */
  shrinking?: {
    /** The smallest scale worth watching. */
    smallest: number;
    /** How much smaller, when it took `over` times too much. */
    by(over: number): number;
    /** The rate to go on with, when the smaller picture may take this much. */
    from(bits: number, shrink: number): number;
    /** Makes everything but the picture smaller first, as long as that is fair. False once it is not. */
    lighten(picture: number): Promise<boolean>;
  };
  encode(bits: number, shrink: number): Promise<unknown>;
  /** Bits per second the finished file spends on what `encode` sets. */
  taken(size: number): Promise<number>;
}

/** Lands just under a size. Encoders miss the rate they are given, some by far, so the finished file decides. */
async function fitSize(job: Job<MediaExport>, { bytes, start, least, most, floor = 0, nearest = (bits) => bits, shrinking, encode, taken }: Fit): Promise<{ bits: number; shrink: number }> {
  const { destination, seconds } = job;
  const spare = `${destination}.fits`;
  const within = (bits: number) => nearest(Math.max(least, Math.min(most, bits)));
  let bits = within(start);
  let shrink = 1;
  let best = 0;
  let kept = { bits, shrink };
  let lowest = floor;
  // The highest rate that fitted and the lowest that did not. The answer is in between.
  let fitted = 0;
  let missed = Infinity;
  const tookAt = new Map<number, number>();
  try {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await encode(bits, shrink);
      const { size } = await stat(destination);
      const took = Math.max(1, await taken(size));
      tookAt.set(bits, took);
      const room = (share: number) => bytes * share * 8 / seconds - (size * 8 / seconds - took);
      let next: number;
      if (size <= bytes) {
        const grew = size > best * 1.005;
        if (size > best) { best = size; kept = { bits, shrink }; await rename(destination, spare); }
        fitted = Math.max(fitted, bits);
        // The floor is only worth a try while it may fit.
        const settled = fitted >= lowest || missed <= lowest || lowest * took / bits > room(1.3);
        if ((size >= bytes * closeEnough && settled) || bits >= within(most) || (!grew && settled)) break;
        next = bits * room(0.975) / took;
        if (!settled) next = Math.max(next, lowest);
      } else {
        missed = Math.min(missed, bits);
        const over = took / Math.max(1, room(0.97));
        if (!best && shrinking && bits <= within(least)) {
          if (await shrinking.lighten(took)) { missed = Infinity; continue; }
          if (room(1) <= 0 || shrink <= shrinking.smallest) break;
          // It will not go this low for a picture this large.
          shrink = Math.max(shrinking.smallest, shrink * Math.max(0.35, Math.min(0.95, shrinking.by(over))));
          bits = within(shrinking.from(room(0.95), shrink));
          missed = Infinity;
          tookAt.clear();
          lowest = 0;
          continue;
        }
        if (bits <= within(least)) break;
        next = bits / over;
      }
      const [low, high] = [tookAt.get(fitted), tookAt.get(missed)];
      if (low && high && next !== lowest) next = fitted * (missed / fitted) ** (Math.log(room(0.97) / low) / Math.log(high / low));
      next = within(next);
      if (next <= fitted || next >= missed) next = within(missed === Infinity ? fitted * 1.2 : Math.sqrt(Math.max(fitted, least) * missed));
      if (next <= fitted * 1.005 || next >= missed * 0.995) break;
      bits = next;
    }
    if (!best) throw new MediaToolError('size-unreachable', 'The file cannot be made that small.');
    await rm(destination, { force: true });
    await rename(spare, destination);
    return kept;
  } finally { await rm(spare, { force: true }); }
}

/** Turns rates into levels and back, over everything the encoder can do. */
function levelScale({ points }: QualityCurve, { levels, step }: VideoPlan) {
  const best = levels[0]!;
  const worst = levels.at(-1)!;
  const direction = Math.sign(worst - best);
  // The curve ends where the source does. Beyond it a step costs about as much as it does between typical levels.
  const steepness = 0.85 / Math.abs(levels[1]! - best);
  const known = points.map(({ level, bitsPerSecond }) => [level, Math.log(Math.max(1, bitsPerSecond))] as const);
  const [top] = known as [readonly [number, number]];
  const bottom = known.at(-1)!;
  const line = [
    ...((top[0] - best) * direction > step ? [[best, top[1] + steepness * Math.abs(top[0] - best)] as const] : []), ...known,
    ...((worst - bottom[0]) * direction > step ? [[worst, bottom[1] - steepness * Math.abs(worst - bottom[0])] as const] : []),
  ];
  const across = (value: number, from: 0 | 1, to: 0 | 1) => {
    const order = Math.sign(line.at(-1)![from] - line[0]![from]);
    const next = line.findIndex((point) => (point[from] - value) * order >= 0);
    if (next <= 0) return (next ? line.at(-1)! : line[0]!)[to];
    const [before, after] = [line[next - 1]!, line[next]!];
    return before[to] + (after[to] - before[to]) * (value - before[from]) / (after[from] - before[from]);
  };
  const levelFor = (bits: number) => Number((Math.round(across(Math.log(Math.max(1, bits)), 1, 0) / step) * step).toFixed(1));
  const bitsFor = (level: number) => Math.exp(across(level, 0, 1));
  return { levelFor, nearest: (bits: number) => bitsFor(levelFor(bits)), least: bitsFor(worst), most: bitsFor(best) };
}

async function convertVideo(job: Job<VideoExport>, curve: QualityCurve | undefined, measure: () => Promise<QualityCurve>): Promise<void> {
  const { engine, info, tracks, choice, destination, seconds, cut } = job;
  const video = info.video;
  if (!video) throw new MediaToolError('failed', info.pictureLeftOut ? `This FFmpeg cannot read a picture in ${info.pictureLeftOut}.` : 'The file has no picture.');
  const plan = planVideo(engine, video, choice);
  const { target } = choice;
  const sourceRate = sourceBits(cut, info, choice);
  const most = asEfficientAs(plan.codec, video.codec) && sourceRate ? sourceRate : Infinity;

  const known = target.by === 'rate' ? undefined : curve ?? await measure();
  const usual = known && videoBitsFor(known, LOOKS_THE_SAME);
  const normalSound = soundRate(info.audio, choice);
  const quietSound = Math.min(normalSound, audioRates[0]);
  let kilobits = normalSound;
  // No track needs more than it has itself, unless a rate was asked for.
  const ratesFor = (each: number) => tracks.audio.map(({ bitsPerSecond }) => choice.audio.kilobitsPerSecond || !bitsPerSecond ? each
    : Math.min(each, Math.max(audioRates[0], Math.round(bitsPerSecond * speedOf(choice) / 1000))));
  // The sound gives way to the picture down to a fifth of the file, unless a rate was asked for that leaves half of it.
  const leastSound = target.by === 'size' ? target.bytes * 0.2 * 8 / seconds / 1000 / tracks.audio.length : kilobits;
  const soundWithin = (each: number) => Math.min(normalSound, Math.max(quietSound, Math.floor(Math.max(each, leastSound))));
  const giveWay = target.by === 'size' && tracks.audio.length > 0 && !((choice.audio.kilobitsPerSecond ?? Infinity) <= leastSound * 2.5);
  // But only while the picture has a use for the room.
  if (giveWay) kilobits = soundWithin((target.bytes * 8 / seconds - (usual! + containerBits) * 0.85) / 1000 / tracks.audio.length);
  let rest = await prepareRest(job, ratesFor(kilobits));
  const setSound = async (each: number) => {
    kilobits = each;
    rest = await prepareRest(job, ratesFor(each));
  };
  // Extra inputs come first in `rest`; the picture has to be mapped before any other track.
  const write = (picture: string[], share: number) => {
    const mapAt = rest.findIndex((arg) => arg === '-map' || arg === '-map_metadata');
    return job.runKept(['-y', ...cut.input, ...rest.slice(0, mapAt), '-map', '0:V:0', ...picture, ...rest.slice(mapAt), destination], share);
  };

  // Without being told, FFmpeg 6 repeats every picture to fill the finer clock the encoder is given. The option had another name before 5.1.
  const timing = [/^n?([0-4]\.|5\.0)/.test(engine.version) ? '-vsync' : '-fps_mode', 'vfr'];
  const filters = (sized: typeof plan) => ['-vf', [...cut.picture, sized.filters].join(','), ...timing];

  if (target.by === 'rate') {
    const bits = Math.max(leastRate, target.kilobitsPerSecond * 1000);
    if (plan.twoPass) await job.runKept(['-y', ...cut.input, '-map', '0:V:0', '-an', '-sn', ...filters(plan), ...plan.encode({ bits }, 1), '-f', 'null', '-'], 0.4);
    await write([...filters(plan), ...plan.encode({ bits }, plan.twoPass ? 2 : undefined)], 1);
    return;
  }

  const pictureBytes = async () => {
    const { stdout } = await runFfmpeg(engine, [...inputArguments(destination, engine.limits), '-map', '0:V:0', '-c', 'copy', '-f', 'framecrc', 'pipe:1'],
      { signal: job.signal, onProgress: () => undefined });
    return bytesIn(readPackets(stdout.toString()).get(0) ?? []);
  };
  const copy = async () => {
    if (!pictureUntouched(info, choice, plan.codec)) return false;
    try { await write(['-c:v', 'copy', ...(plan.codec === 'h265' && choice.format !== 'mkv' ? ['-tag:v', 'hvc1'] : [])], 1); return true; }
    catch (error) {
      // Some old files cannot be moved into a new container as they are.
      if (!(error instanceof MediaToolError) || error.code !== 'failed') throw error;
      return false;
    }
  };
  if (target.by === 'size') {
    const { bytes } = target;
    const total = bytes * 8 / seconds;
    const quietest = ratesFor(giveWay ? quietSound : kilobits).reduce((sum, rate) => sum + rate, 0) * 1000;
    if (total <= quietest * 0.9 + leastRate / 8) throw new MediaToolError('size-unreachable', 'The size is too small for this length.');
    const room = total - ratesFor(kilobits).reduce((sum, rate) => sum + rate, 0) * 1000 - containerBits;
    // With room for all of it, nothing looks better than the source's own picture. What a file needs around it is a guess.
    if (sourceRate && room >= sourceRate * 0.8 && await copy() && (await stat(destination)).size <= bytes) return;
    // Always by level, where the encoder spends as much as each moment needs. Told a rate, it can starve a busy part or
    // a picture that hardly moves, even when it looks twice. Hardware encoders have few levels, so their result can end
    // well under the size, but filling that room by rate looked worse in every trial.
    const levels = levelScale(known!, plan);
    const floor = levels.nearest(usual!);
    const encode = (bits: number, shrink: number) => {
      const sized = shrink === 1 ? plan : planVideo(engine, video, choice, shrink);
      return write([...filters(sized), ...sized.encode({ level: levels.levelFor(bits) })], 0.7);
    };
    // What one kbps of sound for every track takes, with the blocks around it.
    let soundCost = Infinity;
    const start = room - total * 0.03;
    const { bits, shrink } = await fitSize(job, {
      bytes, start: Math.abs(start / floor - 1) < 0.15 ? floor : start, least: levels.least, most: Math.max(floor, Math.min(levels.most, most * 2)), floor,
      nearest: levels.nearest, encode,
      async taken(size) {
        const picture = await pictureBytes() * 8 / seconds;
        soundCost = (size * 8 / seconds - picture) / kilobits;
        return picture;
      },
      shrinking: {
        smallest: Math.min(1, leastPicture / Math.min(plan.size.width, plan.size.height)),
        // Aims for fair quality at the smaller size, where data falls a little slower than the number of pixels.
        by: (over) => (1 / over / 2.5) ** (1 / 1.5),
        from: (picture, scale) => picture / scale ** 1.5,
        async lighten(picture) {
          const next = Math.min(soundWithin((total * 0.98 - picture) / soundCost), soundWithin(kilobits * 0.9));
          if (!giveWay || next >= kilobits) return false;
          await setSound(next);
          return true;
        },
      },
    });
    const { size } = await stat(destination);
    const louder = giveWay ? soundWithin(kilobits + (total * 0.98 - size * 8 / seconds) / soundCost) : kilobits;
    if (louder < kilobits * 1.05) return;
    // The picture took less than expected, so the sound gets back what is left.
    const spare = `${destination}.fits`;
    await rename(destination, spare);
    try {
      await setSound(louder);
      await encode(bits, shrink);
      if ((await stat(destination)).size > bytes) await rename(spare, destination);
    } finally { await rm(spare, { force: true }); }
    return;
  }

  const wanted = videoBitsFor(known!, target.quality);
  if (wanted >= most * 0.95 && await copy()) return;

  // Close to what the source takes, a second encode is likely, so the bar leaves room for it.
  await write([...filters(plan), ...plan.encode({ level: levelForQuality(known!, target.quality) })], wanted > most * 0.5 ? 0.6 : 0.9);
  if (most === Infinity) return;
  const took = await pictureBytes();
  const limit = most * seconds / 8;
  if (took <= limit * 1.02 || await copy()) return;
  // The samples can miss a busy stretch. A little over what the source takes can go without anyone seeing it. More
  // than that means the source was packed better than this encoder can, and holding it to that would spoil the picture.
  if (took > limit * 1.15) return;
  const { quality } = qualityForBytes(known!, (wanted * limit / took * 0.97 + containerBits) * seconds / 8, seconds);
  if (quality < target.quality) await write([...filters(plan), ...plan.encode({ level: levelForQuality(known!, quality) })], 0.95);
}

/** Holds an encoder to its rate, so the size shown beforehand is the size made. MP3 only takes odd rates as an average. */
function steadyRate(encoder: string, loose = false): string[] {
  if (encoder === 'libmp3lame') return loose ? ['-abr', '1'] : [];
  return encoder === 'libopus' ? ['-vbr', 'constrained'] : [];
}

/** What a cover adds to the file. 0 when this FFmpeg cannot write it, and the sound goes without. */
async function sizeOfCover({ engine, source, signal }: Pick<Job<AudioExport>, 'engine' | 'source' | 'signal'>, index: number, codec: string): Promise<number> {
  try {
    const { stdout } = await runFfmpeg(engine, [...inputArguments(source, engine.limits), '-map', `0:${index}`, '-c:v', codec, '-f', 'framecrc', 'pipe:1'], { signal });
    return bytesIn(readPackets(stdout.toString()).get(0) ?? []);
  } catch { signal?.throwIfAborted(); return 0; }
}

/** Pictures that go across as they are. Any other is written as a JPEG. */
const coverCodecOf = (codec: string) => codec === 'png' || codec === 'mjpeg' ? 'copy' : 'mjpeg';

/** How much larger a sound becomes when it keeps the file's cover picture. */
export async function coverBytes(engine: MediaEngine, source: string, { cover }: SourceTracks, signal?: AbortSignal): Promise<number> {
  return cover ? sizeOfCover({ engine, source, signal }, cover.index, coverCodecOf(cover.codec)) : 0;
}

async function convertAudio(job: Job<AudioExport>): Promise<void> {
  const { engine, info, tracks, choice, destination, cut, seconds } = job;
  const { format, target } = choice;
  const [track] = tracks.audio;
  if (!track) throw new MediaToolError('failed', 'The file has no sound.');
  let encoder = pickAudioEncoder(engine, format);
  if (!encoder) throw new MediaToolError('failed', 'This FFmpeg cannot write that kind of sound.');
  const even = choice.audio.evenLoudness ? await measureLoudness(job, track) : undefined;
  const lossless = isLossless(format);
  if (tracks.deepSound && (format === 'wav' || format === 'aiff')) encoder = format === 'wav' ? 'pcm_s24le' : 'pcm_s24be';

  const codec = { mp3: 'mp3', m4a: 'aac', ogg: 'vorbis', opus: 'opus' }[format as string];
  const copy = target.by === 'quality' && !!codec && canCopySound({ ...job, tracks: { ...tracks, audio: [track] } }, codec, [soundRate(info.audio, choice)]);
  const kept = choice.keepCover && tracks.cover && holdsCover(format) ? tracks.cover : undefined;
  const coverCodec = coverCodecOf(kept?.codec ?? '');
  const extra = kept ? await sizeOfCover(job, kept.index, coverCodec) : 0;
  const cover = extra ? kept : undefined;
  const fixed = ['-map', `0:${track.index}`,
    ...(cover ? ['-map', `0:${cover.index}`, '-c:v', coverCodec, '-disposition:v:0', 'attached_pic'] : []),
    ...(copy ? ['-c:a', 'copy'] : ['-filter:a', soundFilters(job, track, even), '-c:a', encoder]), ...(format === 'flac' ? ['-compression_level', '8'] : []),
    // Lossy sources decode to more bits than they ever held, which would double the file.
    ...(format === 'flac' && !tracks.deepSound ? ['-sample_fmt', 's16'] : []),
    '-map_metadata', '-1', '-map_metadata:s:a', '-1', '-map_chapters', '-1'];
  for (const [name, value] of [['title', choice.title ?? info.title], ['artist', choice.artist ?? info.artist]]) if (value) fixed.push('-metadata', `${name}=${value}`);
  if (format === 'mp3' || format === 'aiff') fixed.push('-id3v2_version', '3');
  if (format === 'aiff') fixed.push('-write_id3v2', '1');
  if (format === 'm4a') fixed.push('-movflags', '+faststart');

  const write = (bits: number | undefined, share: number, loose = false) => {
    if (copy) return job.run(['-y', ...cut.input, ...fixed, '-f', muxers[format], destination], share);
    const shape = soundShape(job);
    // Below these rates two channels, or full treble, only add noise.
    if (bits && bits < 48_000 && !shape.includes('-ac')) shape.push('-ac', '1');
    if (bits && bits < 32_000 && format !== 'opus' && !shape.includes('-ar')) shape.push('-ar', '22050');
    return job.runKept(['-y', ...cut.input, ...fixed, ...shape,
      ...(bits ? ['-b:a', String(Math.round(bits)), ...steadyRate(encoder, loose)] : []), '-f', muxers[format], destination], share);
  };
  if (lossless) {
    await write(undefined, 1);
    if (target.by === 'size' && (await stat(destination)).size > target.bytes) throw new MediaToolError('size-unreachable', 'This format keeps everything, so its size cannot be chosen.');
    return;
  }
  // Beyond these an encoder refuses to start. Vorbis has the narrowest range, and wants more for stereo.
  const most = Math.min(510, soundRate(info.audio, { ...choice, audio: { ...choice.audio, kilobitsPerSecond: Infinity } })) * 1000;
  const least = format !== 'ogg' ? leastRate : choice.audio.channels === 2 ? 48_000 : choice.audio.sampleRate ? 32_000 : 16_000;
  if (target.by !== 'size') {
    const wanted = target.by === 'rate' ? target.kilobitsPerSecond : soundRate(info.audio, choice);
    await write(Math.min(most, Math.max(least, wanted * 1000)), 1);
    return;
  }
  const has = (info.audio?.bitsPerSecond ?? Infinity) * speedOf(choice) * 1.2;
  const rest = 1500 + extra * 8 / seconds;
  const start = target.bytes * 0.985 * 8 / seconds - rest;
  if (start <= 0) throw new MediaToolError('size-unreachable', 'The size is too small for this length.');
  await fitSize(job, {
    bytes: target.bytes, start, least: Math.min(least, most), most: Math.min(most, Math.max(least, has)), encode: (bits) => write(bits, 0.7, true),
    taken: async (size) => size * 8 / seconds - rest,
  });
}

/** FFmpeg can end well and still have written a track with nothing in it. */
async function checkTracks({ engine, destination, tracks, choice, signal }: Job<MediaExport>): Promise<void> {
  const wanted = choice.kind === 'video' ? 1 + tracks.audio.length : 1;
  // The start says enough, unless a copied track begins late.
  for (const start of [['-t', '5'], []]) {
    const { stdout } = await runFfmpeg(engine, [...inputArguments(destination, engine.limits), '-map', '0:V?', '-map', '0:a?', '-c', 'copy', ...start, '-f', 'framecrc', 'pipe:1'],
      { signal, onProgress: () => undefined });
    if (readPackets(stdout.toString()).size === wanted) return;
  }
  throw new MediaToolError('failed', 'Part of the file could not be written.');
}

/**
 * Writes one file. `destination` must not exist yet; it is removed again when the job fails or is stopped.
 * By size, the result is never above the size asked for.
 */
export async function convertMedia(
  engine: MediaEngine, source: string, destination: string, info: MediaInfo, choice: MediaExport, { curve, tracks: known, signal, onProgress }: ConvertOptions = {},
): Promise<{ bytes: number }> {
  signal?.throwIfAborted();
  if (await access(destination).then(() => true, () => false)) throw new MediaToolError('failed', 'The file is already there.');
  if (!info.duration) throw new MediaToolError('failed', 'The file has no length.');
  const kept = keptDuration(choice.trim, info.duration);
  if (kept <= 0) throw new MediaToolError('failed', 'Nothing is left after trimming.');
  const seconds = kept / speedOf(choice);
  const bar = progressBar(onProgress);
  const folder = await mkdtemp(path.join(tmpdir(), 'media-convert-'));
  try {
    const run = async (args: string[], share: number, partDone = (at: number) => at / seconds) => {
      const step = bar.step(share);
      const { log } = await runFfmpeg(engine, args, { signal, cwd: folder, onProgress: (at) => step(partDone(at)) });
      step(1);
      return log;
    };
    const tracks = known ?? await readTracks(engine, source, signal);
    const cut = await keptPart(engine, source, info, choice, signal);
    const { pace } = cut;
    const job: Job<MediaExport> = {
      engine, source, info, choice, seconds, folder, signal, tracks, cut, run, destination: path.resolve(destination),
      runKept: (args, share) => pace ? run([...args, ...pace.args], share, (at) => at / pace.seconds) : run(args, share),
    };
    if (choice.kind === 'audio') await convertAudio(job as Job<AudioExport>);
    else await convertVideo(job as Job<VideoExport>, curve, () => measureVideo(engine, source, info, choice, { signal, kept: cut, onProgress: bar.step(0.15) }));
    await checkTracks(job);
    signal?.throwIfAborted();
    const { size: bytes } = await stat(destination);
    if (!bytes) throw new MediaToolError('failed', 'The result is empty.');
    bar.show(1);
    return { bytes };
  } catch (error) {
    await rm(destination, { force: true });
    throw error;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
