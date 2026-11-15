import fs from 'node:fs';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const roots: string[] = [];
const originalLink = fs.promises.link;

afterEach(async () => {
  fs.promises.link = originalLink;
  syncBuiltinESMExports();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('portable board manifest publication fallback', () => {
  it('copies the manifest when the destination filesystem does not support hard links', async () => {
    vi.resetModules();
    const link = vi.fn(async () => {
      throw Object.assign(new Error('hard links are unsupported'), { code: 'ENOTSUP' });
    });
    fs.promises.link = link;
    syncBuiltinESMExports();

    try {
      const { LibraryStore } = await import('../../../../apps/soundboard/main/library-store');
      const root = await mkdtemp(path.join(os.tmpdir(), 'soundboard-no-hardlink-'));
      roots.push(root);
      const store = new LibraryStore(root);
      const board = (await store.createBoard('Portable')).boards[0]!;
      const parent = path.join(root, 'exports');
      await mkdir(parent);

      const exported = await store.exportBoard(board.id, parent);
      const manifest = JSON.parse(await readFile(path.join(exported.directory, 'board.json'), 'utf8'));
      expect(manifest.board.name).toBe('Portable');
      expect(link).toHaveBeenCalledOnce();
    } finally {
      fs.promises.link = originalLink;
      syncBuiltinESMExports();
    }
  });
});
