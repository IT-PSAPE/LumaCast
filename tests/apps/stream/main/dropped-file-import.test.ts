// @vitest-environment node
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ImportedPresentation, MediaAsset } from '../../../../apps/stream/shared/desktop-api';
import { importDroppedFiles, MAX_DROPPED_FILES, validateDroppedFilePaths } from '../../../../apps/stream/main/dropped-file-import';

function asset(filePath: string, kind: MediaAsset['kind']): MediaAsset {
  return { id: `asset-${path.basename(filePath)}`, name: path.basename(filePath, path.extname(filePath)), extension: path.extname(filePath).slice(1).toLowerCase(), kind };
}

const presentation: ImportedPresentation = { name: 'Show', slides: [{ assetId: 'slide', assetExtension: 'png', name: 'Slide 1' }] };

describe('Stream dropped-file import', () => {
  it('validates a bounded native path list and rejects malformed IPC payloads', () => {
    expect(validateDroppedFilePaths(['/tmp/a.png'])).toEqual(['/tmp/a.png']);
    expect(() => validateDroppedFilePaths([])).toThrow('Drop between 1 and 100 files');
    expect(() => validateDroppedFilePaths(Array.from({ length: MAX_DROPPED_FILES + 1 }, () => '/tmp/a.png'))).toThrow('Drop between 1 and 100 files');
    expect(() => validateDroppedFilePaths(['/tmp/\0.png'])).toThrow('could not be read');
    expect(() => validateDroppedFilePaths([3])).toThrow('could not be read');
  });

  it('imports supported mixed types in drop order and keeps individual failures as results', async () => {
    const calls: string[] = [];
    const mediaAssets = {
      importDroppedFile: vi.fn(async (filePath: string) => {
        calls.push(`media:${path.basename(filePath)}`);
        if (filePath.endsWith('bad.mp4')) throw new Error('File is empty.');
        const extension = path.extname(filePath).toLowerCase();
        const kind = extension === '.wav' ? 'audio' : extension === '.mkv' || extension === '.mp4' ? 'video' : 'image';
        return asset(filePath, kind);
      }),
    };
    const presentations = {
      importDroppedFile: vi.fn(async (filePath: string) => {
        calls.push(`presentation:${path.basename(filePath)}`);
        return presentation;
      }),
    };

    const results = await importDroppedFiles([
      '/drop/first.PNG', '/drop/music.wav', '/drop/clip.MKV', '/drop/show.PDF', '/drop/unsupported.txt', '/drop/bad.mp4',
    ], mediaAssets, presentations);

    expect(calls).toEqual([
      'media:first.PNG', 'media:music.wav', 'media:clip.MKV', 'presentation:show.PDF', 'media:bad.mp4',
    ]);
    expect(results.map((result) => result.kind)).toEqual(['media', 'media', 'media', 'presentation', 'error', 'error']);
    expect(results.map((result) => result.fileName)).toEqual(['first.PNG', 'music.wav', 'clip.MKV', 'show.PDF', 'unsupported.txt', 'bad.mp4']);
    expect(results[0]).toMatchObject({ kind: 'media', asset: { kind: 'image', extension: 'png' } });
    expect(results[1]).toMatchObject({ kind: 'media', asset: { kind: 'audio', extension: 'wav' } });
    expect(results[2]).toMatchObject({ kind: 'media', asset: { kind: 'video', extension: 'mkv' } });
    expect(results[3]).toMatchObject({ kind: 'presentation', presentation: { name: 'Show' } });
    expect(results[4]).toMatchObject({ kind: 'error', message: 'This file type is not supported.' });
    expect(results[5]).toMatchObject({ kind: 'error', message: 'File is empty.' });
  });

  it('keeps a file with no native path as a per-file failure', async () => {
    const results = await importDroppedFiles([''], { importDroppedFile: vi.fn() }, { importDroppedFile: vi.fn() });
    expect(results).toEqual([{ kind: 'error', fileName: 'Dropped file', message: 'The dropped file path is unavailable.' }]);
  });
});
