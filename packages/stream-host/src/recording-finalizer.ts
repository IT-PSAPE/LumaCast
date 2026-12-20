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
const PUBLICATION_IDLE_TIMEOUT_MS = 10_000;
const activeFinalizerCancellations = new Set<() => void>();

/** Last-resort kill for abnormal exit paths; graceful quit awaits finalization instead. */
export function killActiveRecordingFinalizers(): void {
  for (const cancel of activeFinalizerCancellations) cancel();
}

export interface RecordingMuxInputs {
  videoPath: string;
  audioTracks: Array<{ track: AudioTrack; path: string }>;
}

/** Publish without replacing an existing file. The caller owns source cleanup. */
export async function publishRecordingFileWithoutReplacing(sourcePath: string, finalPath: string, signal?: AbortSignal, onCopyProgress?: () => void): Promise<void> {
  signal?.throwIfAborted();
  let abandoned = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    // A link cannot be cancelled once submitted. If it finishes after an
    // abort or timeout, remove the new link and leave the source untouched.
    const linking = link(sourcePath, finalPath).then(async () => {
      if (abandoned || signal?.aborted) {
        void rm(finalPath, { force: true }).catch(() => undefined);
        throw new Error('Recording export was cancelled.');
      }
    });
    await Promise.race([linking, new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error('Recording export was cancelled.'));
      signal?.addEventListener('abort', onAbort, { once: true });
      timeout = setTimeout(() => reject(new Error('Recording publication stopped responding.')), PUBLICATION_IDLE_TIMEOUT_MS);
    })]);
    if (signal?.aborted) {
      void rm(finalPath, { force: true }).catch(() => undefined);
      throw new Error('Recording export was cancelled.');
    }
  } catch (error) {
    abandoned = true;
    clearTimeout(timeout);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    if (signal?.aborted) throw new Error('Recording export was cancelled.', { cause: error });
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'EEXIST') throw error;
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP'
      && code !== 'EXDEV' && code !== 'EMLINK' && code !== 'ENOSYS' && code !== 'EINVAL') throw error;
    // Removable disks may not support hard links. A multi-GB copy needs the
    // same cancellation and progress treatment as an encoder, even for WebM.
    signal?.throwIfAborted();
    const source = createReadStream(sourcePath, { highWaterMark: 1024 * 1024 });
    const destination = createWriteStream(finalPath, { flags: 'wx' });
    const copy = new AbortController();
    const cancelCopy = () => copy.abort();
    signal?.addEventListener('abort', cancelCopy, { once: true });
    let idleTimeout: ReturnType<typeof setTimeout> | undefined;
    const armIdleTimeout = () => {
      clearTimeout(idleTimeout);
      idleTimeout = setTimeout(cancelCopy, PUBLICATION_IDLE_TIMEOUT_MS);
    };
    const progress = () => { armIdleTimeout(); onCopyProgress?.(); };
    armIdleTimeout();
    let created = false;
    destination.once('open', () => { created = true; });
    source.on('data', progress);
    let onCopyAbort!: () => void;
    const stopped = new Promise<never>((_, reject) => {
      onCopyAbort = () => reject(new Error('Recording publication stopped responding.'));
      copy.signal.addEventListener('abort', onCopyAbort, { once: true });
    });
    try {
      await Promise.race([pipeline(source, destination, { signal: copy.signal }), stopped]);
      signal?.throwIfAborted();
    } catch (error) {
      // The copy may still be waiting on a filesystem operation. Remove only
      // a file we opened exclusively, once its stream has closed.
      const removePartial = () => { if (created) void rm(finalPath, { force: true }).catch(() => undefined); };
      if (destination.closed) removePartial();
      else destination.once('close', removePartial);
      source.destroy();
      destination.destroy();
      if (signal?.aborted) throw new Error('Recording export was cancelled.', { cause: error });
      if (copy.signal.aborted) throw new Error('Recording publication stopped responding.', { cause: error });
      throw error;
    } finally {
      clearTimeout(idleTimeout);
      signal?.removeEventListener('abort', cancelCopy);
      copy.signal.removeEventListener('abort', onCopyAbort);
      source.off('data', progress);
    }
  } finally {
    clearTimeout(timeout);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
  // The caller removes the source only after accepting the publication.
}

export function buildRecordingMuxArguments(inputs: RecordingMuxInputs, temporaryOutput: string, settings: RecordingOutputSettings): string[] {
  // Recording export can run while live outputs are active. Bound decoder
  // and filter workers so its defaults do not compete with capture threads.
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-filter_threads', '2', '-threads', '2', '-f', 'webm', '-i', inputs.videoPath];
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
      if (signal?.aborted) {
        void rm(finalPath, { force: true }).catch(() => undefined);
        throw new Error('Recording export was cancelled.');
      }
      // Publication is committed. Cleanup must not hold the export open if
      // the storage device stops responding.
      void Promise.all([temporaryOutput, inputs.videoPath, ...inputs.audioTracks.map((audio) => audio.path)].map((input) => rm(input, { force: true }).catch(() => undefined)));
      return path.basename(finalPath);
    } catch (error) {
      void rm(temporaryOutput, { force: true }).catch(() => undefined);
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
