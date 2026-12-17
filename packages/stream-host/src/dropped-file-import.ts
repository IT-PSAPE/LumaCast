import path from 'node:path';
import type { DroppedFileImportResult } from '@lumacast/stream-model';
import { mediaKindForPath, type MediaAssetStore } from './media-assets';
import { PRESENTATION_EXTENSIONS } from './presentation-render';
import type { PresentationImporter } from './presentation-import';

export const MAX_DROPPED_FILES = 100;
const MAX_DROPPED_PATH_LENGTH = 32_768;

export function validateDroppedFilePaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_DROPPED_FILES) {
    throw new Error(`Drop between 1 and ${MAX_DROPPED_FILES} files at a time.`);
  }
  const paths = Array.from(value) as unknown[];
  if (paths.some((item) => typeof item !== 'string' || item.length > MAX_DROPPED_PATH_LENGTH || item.includes('\0'))) {
    throw new Error('The dropped files could not be read.');
  }
  return paths as string[];
}

function resultFileName(sourcePath: string): string {
  const name = path.basename(sourcePath).replace(/[\u0000-\u001f]/g, '').slice(0, 160);
  return name || 'Dropped file';
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : 'The file could not be imported.';
  return message.slice(0, 512);
}

/** Imports dropped paths in their native order; one bad file does not discard successful siblings. */
export async function importDroppedFiles(
  paths: readonly string[],
  mediaAssets: Pick<MediaAssetStore, 'importDroppedFile'>,
  presentations: Pick<PresentationImporter, 'importDroppedFile'>,
): Promise<DroppedFileImportResult[]> {
  const results: DroppedFileImportResult[] = [];
  for (const sourcePath of paths) {
    const fileName = resultFileName(sourcePath);
    try {
      if (!path.isAbsolute(sourcePath) || sourcePath.length > MAX_DROPPED_PATH_LENGTH) {
        throw new Error('The dropped file path is unavailable.');
      }
      const mediaKind = mediaKindForPath(sourcePath);
      if (mediaKind) {
        results.push({ kind: 'media', fileName, asset: await mediaAssets.importDroppedFile(sourcePath) });
        continue;
      }
      const extension = path.extname(sourcePath).slice(1).toLowerCase();
      if ((PRESENTATION_EXTENSIONS as readonly string[]).includes(extension)) {
        results.push({ kind: 'presentation', fileName, presentation: await presentations.importDroppedFile(sourcePath) });
        continue;
      }
      throw new Error('This file type is not supported.');
    } catch (error) {
      results.push({ kind: 'error', fileName, message: errorMessage(error) });
    }
  }
  return results;
}
