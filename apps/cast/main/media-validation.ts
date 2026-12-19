import path from 'node:path';
import type { MediaAssetType } from '@lumacast/composition';
import { sniffMediaType } from './agent/path-authorization';
import { resolveLocalMediaSourcePath } from './media-source-path';
export { MEDIA_FILE_EXTENSIONS } from '../shared/media-file-kinds';

/** Check the bytes before copying a file or changing an asset's declared kind. */
export async function validateMediaSourceKind(source: string, expected: MediaAssetType): Promise<void> {
  const filePath = resolveLocalMediaSourcePath(source);
  if (!filePath) throw new Error('Select a local media file to continue.');

  let detected: MediaAssetType | null;
  try {
    detected = await sniffMediaType(filePath);
  } catch {
    throw new Error(`Could not read the selected media file: ${path.basename(filePath)}`);
  }
  if (!detected) {
    throw new Error(`Unsupported media file: ${path.basename(filePath)}. Select a supported ${expected} file.`);
  }
  if (detected !== expected) {
    throw new Error(`Expected ${expected} media, but ${path.basename(filePath)} is ${detected} media.`);
  }
}
