import { app } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { mediaEngineExecutableName, toStreamPlatform } from '../shared/platform-capabilities';

export function bundledMediaEnginePath(): string {
  const executable = mediaEngineExecutableName(toStreamPlatform(process.platform));
  if (app.isPackaged) return path.join(process.resourcesPath, 'media-engine', executable);

  const vendorDirectory = process.env.LUMASTREAM_STREAM_DEVELOPMENT_ENGINE === '1' ? 'ffmpeg-development' : 'ffmpeg';
  const vendorParent = path.join(app.getAppPath(), 'vendor');
  const engineDirectory = path.join(vendorParent, vendorDirectory);
  const previousDirectory = path.join(vendorParent, `.${vendorDirectory}-previous`);
  const selectedDirectory = !existsSync(engineDirectory) && existsSync(previousDirectory) ? previousDirectory : engineDirectory;
  return path.join(selectedDirectory, 'bin', executable);
}
