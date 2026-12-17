import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, link, rm } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import type { AudioTrack, RecordingOutputSettings } from '@lumacast/stream-model';
import { bundledMediaEnginePath } from './media-engine-path';
import { buildRecordingVideoEncoderArguments } from './output-encoder';

const activeFinalizerChildren = new Set<ChildProcess>();

/** Last-resort kill for abnormal exit paths; graceful quit awaits finalization instead. */
export function killActiveRecordingFinalizers(): void {
  for (const child of activeFinalizerChildren) child.kill();
  activeFinalizerChildren.clear();
}

export interface RecordingMuxInputs {
  videoPath: string;
  audioTracks: Array<{ track: AudioTrack; path: string }>;
}

export async function publishRecordingFileWithoutReplacing(sourcePath: string, finalPath: string): Promise<void> {
  try {
    await link(sourcePath, finalPath);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'EEXIST') throw error;
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP'
      && code !== 'EXDEV' && code !== 'EMLINK' && code !== 'ENOSYS' && code !== 'EINVAL') throw error;
    await copyFile(sourcePath, finalPath, fsConstants.COPYFILE_EXCL);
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
  async finalize(inputs: RecordingMuxInputs, finalPath: string, settings: RecordingOutputSettings): Promise<string> {
    const temporaryOutput = path.join(path.dirname(finalPath), `.lumastream-${randomUUID()}.${settings.container}`);
    const args = buildRecordingMuxArguments(inputs, temporaryOutput, settings);
    try {
      await this.run(args);
      await publishRecordingFileWithoutReplacing(temporaryOutput, finalPath);
      await Promise.all([inputs.videoPath, ...inputs.audioTracks.map((audio) => audio.path)].map((input) => rm(input, { force: true }).catch(() => undefined)));
      return path.basename(finalPath);
    } catch (error) {
      await rm(temporaryOutput, { force: true });
      throw error instanceof Error ? error : new Error('Recording export failed.');
    }
  }

  private run(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error); else resolve();
      };
      let child: ChildProcess;
      try {
        child = spawn(bundledMediaEnginePath(), args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch {
        finish(new Error('The bundled media engine could not start.'));
        return;
      }
      activeFinalizerChildren.add(child);
      child.stderr?.on('data', () => undefined);
      child.on('error', () => finish(new Error('The bundled media engine could not start.')));
      child.on('close', (code) => {
        activeFinalizerChildren.delete(child);
        finish(code === 0 ? undefined : new Error('The recording encoder failed.'));
      });
    });
  }
}
