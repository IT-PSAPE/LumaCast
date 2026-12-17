import { app } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { mediaEngineExecutableName, toStreamPlatform } from '@lumacast/stream-model';

export interface MediaEngineLocation {
  /** Directory holding `ffmpeg/` and `ffmpeg-development/` in an unpackaged app (the host's `vendor/`). A packaged app ignores it. */
  vendorDirectory: string;
}

let location: MediaEngineLocation | null = null;

/** The application calls this once, before any output starts, so the host never derives paths from the app directory. */
export function configureMediaEngine(next: MediaEngineLocation): void {
  location = next;
}

export function bundledMediaEnginePath(): string {
  const executable = mediaEngineExecutableName(toStreamPlatform(process.platform));
  if (app.isPackaged) return path.join(process.resourcesPath, 'media-engine', executable);

  if (!location) throw new Error('The media engine location is not configured.');
  const vendorDirectory = process.env.LUMASTREAM_STREAM_DEVELOPMENT_ENGINE === '1' ? 'ffmpeg-development' : 'ffmpeg';
  const vendorParent = location.vendorDirectory;
  const engineDirectory = path.join(vendorParent, vendorDirectory);
  const previousDirectory = path.join(vendorParent, `.${vendorDirectory}-previous`);
  const selectedDirectory = !existsSync(engineDirectory) && existsSync(previousDirectory) ? previousDirectory : engineDirectory;
  return path.join(selectedDirectory, 'bin', executable);
}
