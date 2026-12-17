import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, rm } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import type { AudioTrack, RecordingOutputSettings } from '@lumacast/stream-model';
import { bundledMediaEnginePath } from './media-engine-path';
import { buildRecordingVideoEncoderArguments } from './output-encoder';

// A progressing export can run for hours. Only a lack of encoder progress is timed out.
export const FINALIZER_IDLE_TIMEOUT_MS = 120_000;
const FINALIZER_KILL_TIMEOUT_MS = 5_000;
const activeFinalizerCancellations = new Set<() => void>();

/** Last-resort kill for abnormal exit paths; graceful quit awaits finalization instead. */
export function killActiveRecordingFinalizers(): void {
  for (const cancel of activeFinalizerCancellations) cancel();
}

export interface RecordingMuxInputs {
  videoPath: string;
  audioTracks: Array<{ track: AudioTrack; path: string }>;
}

export async function publishRecordingFileWithoutReplacing(sourcePath: string, finalPath: string, signal?: AbortSignal, onCopyProgress?: () => void): Promise<void> {
  try {
    await link(sourcePath, finalPath);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'EEXIST') throw error;
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP'
      && code !== 'EXDEV' && code !== 'EMLINK' && code !== 'ENOSYS' && code !== 'EINVAL') throw error;
    // Removable disks may not support hard links. A multi-GB copy needs the
    // same cancellation and progress treatment as an encoder, even for WebM.
    signal?.throwIfAborted();
    const source = createReadStream(sourcePath, { highWaterMark: 1024 * 1024 });
    const destination = createWriteStream(finalPath, { flags: 'wx' });
    let created = false;
    destination.once('open', () => { created = true; });
    if (onCopyProgress) source.on('data', onCopyProgress);
    try {
      await pipeline(source, destination, { signal });
    } catch (error) {
      if (created) await rm(finalPath, { force: true }).catch(() => undefined);
      if (signal?.aborted) throw new Error('Recording export was cancelled.', { cause: error });
      throw error;
    }
  }
  await rm(sourcePath, { force: true });
}

export function buildRecordingMuxArguments(inputs: RecordingMuxInputs, temporaryOutput: string, settings: RecordingOutputSettings): string[] {
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-f', 'webm', '-i', inputs.videoPath];
  for (const audio of inputs.audioTracks) args.push('-f', 'webm', '-i', audio.path);
  args.push('-map', '0:v:0');
  inputs.audioTracks.forEach((audio, index) => {
    args.push('-map', `${index + 1}:a:0`, `-metadata:s:a:${index}`, `title=Track ${audio.track}`);
  });
  if (settings.container === 'mp4') {
    args.push(...buildRecordingVideoEncoderArguments(settings));
    if (inputs.audioTracks.length > 0) args.push('-c:a', 'aac', '-b:a', `${settings.audioBitrateKbps}k`, '-ar', '48000', '-ac', '2');
    args.push('-movflags', '+faststart', '-f', 'mp4', temporaryOutput);
  } else {
    args.push('-c', 'copy', '-f', settings.container === 'mkv' ? 'matroska' : 'webm', temporaryOutput);
  }
  return args;
}

export class RecordingFinalizer {
  private encoders = 0;

  /** Only the encoder has a progress watchdog. File operations keep the normal close deadline. */
  get isEncoding(): boolean { return this.encoders > 0; }

  async finalize(inputs: RecordingMuxInputs, finalPath: string, settings: RecordingOutputSettings, signal?: AbortSignal, onCopyProgress?: () => void): Promise<string> {
    const temporaryOutput = path.join(path.dirname(finalPath), `.lumastream-${randomUUID()}.${settings.container}`);
    const args = buildRecordingMuxArguments(inputs, temporaryOutput, settings);
    try {
      this.encoders += 1;
      try { await this.run(args, signal); }
      finally { this.encoders -= 1; }
      if (signal?.aborted) throw new Error('Recording export was cancelled.');
      await publishRecordingFileWithoutReplacing(temporaryOutput, finalPath, signal, onCopyProgress);
      await Promise.all([inputs.videoPath, ...inputs.audioTracks.map((audio) => audio.path)].map((input) => rm(input, { force: true }).catch(() => undefined)));
      return path.basename(finalPath);
    } catch (error) {
      await rm(temporaryOutput, { force: true }).catch(() => undefined);
      throw error instanceof Error ? error : new Error('Recording export failed.');
    }
  }

  private run(args: string[], signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let terminationError: Error | undefined;
      const cancel = () => terminate(new Error('Recording export was cancelled.'));
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(idleTimer);
        clearTimeout(killTimer);
        signal?.removeEventListener('abort', cancel);
        activeFinalizerCancellations.delete(cancel);
        if (error) reject(error); else resolve();
      };
      if (signal?.aborted) {
        finish(new Error('Recording export was cancelled.'));
        return;
      }
      let child: ChildProcess;
      try {
        child = spawn(bundledMediaEnginePath(), ['-progress', 'pipe:2', '-stats_period', '1', ...args], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch {
        finish(new Error('The bundled media engine could not start.'));
        return;
      }
      const armIdleTimer = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => terminate(new Error('Recording export stopped responding.')), FINALIZER_IDLE_TIMEOUT_MS);
      };
      function terminate(error: Error): void {
        if (settled || terminationError) return;
        terminationError = error;
        clearTimeout(idleTimer);
        // Wait briefly for close before releasing the source files, even if kill fails.
        killTimer = setTimeout(() => finish(error), FINALIZER_KILL_TIMEOUT_MS);
        try { child.kill('SIGKILL'); } catch { /* The kill deadline still settles the export. */ }
      }
      activeFinalizerCancellations.add(cancel);
      signal?.addEventListener('abort', cancel, { once: true });
      armIdleTimer();
      let buffered = '';
      const progress = new Map<string, number>();
      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (settled || terminationError) return;
        buffered += chunk.toString();
        const lines = buffered.split('\n');
        buffered = (lines.pop() ?? '').slice(-1024);
        for (const line of lines) {
          const match = /^(frame|out_time_us|out_time_ms|total_size)=(\d+)\r?$/.exec(line);
          if (!match) continue;
          const value = Number(match[2]);
          if (value > (progress.get(match[1]!) ?? 0)) {
            progress.set(match[1]!, value);
            if (!terminationError) armIdleTimer();
          }
        }
      });
      child.on('error', () => finish(terminationError ?? new Error('The bundled media engine could not start.')));
      child.on('close', (code) => {
        finish(terminationError ?? (code === 0 ? undefined : new Error('The recording encoder failed.')));
      });
    });
  }
}
