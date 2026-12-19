import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Settings } from '../shared/api';
import type { Format, Tools } from '../shared/formats';

const execute = promisify(execFile);
const demuxers = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegvideo,mpegts,mpegtsraw,flv,asf,asf_o,mxf,ogg,mp3,wav,flac,aac,aiff,ape,caf,ac3,amr,amrnb,amrwb,wv,tta';
const inputLimits = ['-protocol_whitelist', 'file', '-format_whitelist', demuxers];
const probeLimit = 20_000;

export interface Engines {
  ffmpeg?: string;
  ffprobe?: string;
  ghostscript?: string;
}

async function findExecutable(names: string[]): Promise<string | undefined> {
  const folders = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    ...(process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'] : []),
  ].filter(path.isAbsolute);
  for (const folder of new Set(folders)) {
    for (const name of names) {
      const executable = path.join(folder, name);
      try {
        await access(executable, constants.X_OK);
        return executable;
      } catch { /* Try the next location. */ }
    }
  }
  return undefined;
}

export async function discoverEngines(): Promise<Engines> {
  const windows = process.platform === 'win32';
  const [ffmpeg, ffprobe, ghostscript] = await Promise.all([
    findExecutable([windows ? 'ffmpeg.exe' : 'ffmpeg']),
    findExecutable([windows ? 'ffprobe.exe' : 'ffprobe']),
    findExecutable(windows ? ['gswin64c.exe', 'gswin32c.exe', 'gs.exe'] : ['gs']),
  ]);
  return { ffmpeg, ffprobe, ghostscript };
}

export function availableTools(engines: Engines): Tools {
  return { media: !!(engines.ffmpeg && engines.ffprobe), ghostscript: !!engines.ghostscript };
}

export async function runTool(executable: string, args: string[], options: { cwd?: string; timeout: number; signal?: AbortSignal }): Promise<Buffer> {
  const { signal, ...execution } = options;
  signal?.throwIfAborted();
  const running = execute(executable, args, {
    ...execution, windowsHide: true, encoding: 'buffer', maxBuffer: 2 * 1024 * 1024,
  });
  // Wait for execFile's close callback after killing the tool so cleanup cannot
  // race a child that still has the staged output open.
  const stop = () => { running.child.kill('SIGKILL'); };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const { stdout } = await running;
    signal?.throwIfAborted();
    return stdout;
  } catch (error) {
    signal?.throwIfAborted();
    const failure = error as { killed?: boolean; stderr?: Buffer; stdout?: Buffer };
    if (failure.killed) throw new Error('The file took too long to process. Try a smaller file.', { cause: error });
    const diagnostic = (failure.stderr?.toString() || failure.stdout?.toString() || '').trim()
      .split(/\r?\n/).filter(Boolean).slice(-3).join(' ').slice(0, 450);
    throw new Error(diagnostic || 'The file could not be processed by the local tool.', { cause: error });
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

function positive(value?: string | number): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

export async function inspectMedia(executable: string, source: string) {
  const output = await runTool(executable, [
    '-v', 'error', ...inputLimits, '-show_entries',
    'format=duration:stream=codec_type,width,height,duration:stream_disposition=attached_pic',
    '-of', 'json', '-i', source,
  ], { timeout: probeLimit });
  const meta = JSON.parse(output.toString()) as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number; duration?: string; disposition?: { attached_pic?: number } }[];
  };
  const video = meta.streams?.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const audio = meta.streams?.find((stream) => stream.codec_type === 'audio');
  return {
    width: positive(video?.width), height: positive(video?.height),
    duration: positive(meta.format?.duration) ?? positive(video?.duration) ?? positive(audio?.duration),
    hasVideo: !!video, hasAudio: !!audio,
  };
}

export function mediaThumbnail(executable: string, source: string): Promise<Buffer> {
  return runTool(executable, [
    '-v', 'error', '-nostdin', ...inputLimits, '-i', source, '-map', '0:V:0',
    '-vf', "scale='min(640,iw)':-2", '-frames:v', '1', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
  ], { timeout: probeLimit });
}

const audioCodecs: Partial<Record<Format, readonly string[]>> = {
  mp3: ['libmp3lame'], m4a: ['aac'], wav: ['pcm_s16le'], flac: ['flac'],
  ogg: ['libvorbis'], opus: ['libopus'], aiff: ['pcm_s16be'],
};

const videoCodecs: Partial<Record<Format, { video: string; audio: string; extra: string[] }>> = {
  mp4: { video: 'libx264', audio: 'aac', extra: ['-preset', 'fast', '-movflags', '+faststart'] },
  mov: { video: 'libx264', audio: 'aac', extra: ['-preset', 'fast', '-movflags', '+faststart'] },
  mkv: { video: 'libx264', audio: 'aac', extra: ['-preset', 'fast'] },
  webm: { video: 'libvpx-vp9', audio: 'libopus', extra: ['-b:v', '0', '-deadline', 'good', '-cpu-used', '4'] },
};

export async function exportMedia(executable: string, source: string, destination: string, settings: Settings, signal?: AbortSignal) {
  const { format, quality, start = 0, end } = settings;
  const audio = audioCodecs[format];
  const video = videoCodecs[format];
  const args = ['-v', 'error', '-nostdin', '-n', ...inputLimits, '-i', source];
  if (start > 0) args.push('-ss', String(start));
  if (end !== undefined) args.push('-t', String(end - start));
  args.push('-map_metadata', '-1', '-map_chapters', '-1');
  const bitrate = `${Math.round(48 + quality * 1.92)}k`;
  if (audio) {
    args.push('-map', '0:a:0', '-c:a', ...audio);
    if (format === 'flac') args.push('-compression_level', '8');
    if (format !== 'wav' && format !== 'aiff' && format !== 'flac') args.push('-b:a', bitrate);
    if (format === 'opus') args.push('-f', 'opus');
  } else if (video) {
    const crf = Math.round(42 - quality * 0.25) + (format === 'webm' ? 8 : 0);
    args.push(
      '-map', '0:V:0', '-map', '0:a:0?', '-c:v', video.video, '-crf', String(crf),
      '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt', 'yuv420p', '-c:a', video.audio, '-b:a', bitrate, ...video.extra,
    );
  } else {
    throw new Error('Choose an audio or video format.');
  }
  await runTool(executable, [...args, destination], { timeout: 30 * 60_000, signal });
}
