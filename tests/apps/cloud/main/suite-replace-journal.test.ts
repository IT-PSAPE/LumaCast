import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReplaceJournalStore } from '../../../../apps/cloud/main/suite/replace-journal';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'replace-journal-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const entry = {
  id: 'op-1',
  app: 'cast' as const,
  targetPath: '/Users/t/Applications/LumaCast.app',
  backupPath: '/Users/t/Applications/.LumaCast.app.backup-abcd1234',
  startedAt: '2026-11-12T00:00:00.000Z',
};

describe('ReplaceJournalStore', () => {
  it('persists begun entries across a reopen and forgets ended ones', async () => {
    const file = path.join(dir, 'replace-journal.json');
    const store = await ReplaceJournalStore.open(file);
    await store.begin(entry);
    expect((await ReplaceJournalStore.open(file)).pending()).toEqual([entry]);
    await store.end('op-1');
    expect((await ReplaceJournalStore.open(file)).pending()).toEqual([]);
  });

  it('starts empty on a corrupt file and on an unknown app id', async () => {
    const file = path.join(dir, 'replace-journal.json');
    await writeFile(file, '{not json');
    expect((await ReplaceJournalStore.open(file)).pending()).toEqual([]);
    await writeFile(file, JSON.stringify({ entries: [{ ...entry, app: 'nope' }] }));
    expect((await ReplaceJournalStore.open(file)).pending()).toEqual([]);
  });

  it('writes atomically (no leftover temp file)', async () => {
    const file = path.join(dir, 'replace-journal.json');
    const store = await ReplaceJournalStore.open(file);
    await store.begin(entry);
    expect(JSON.parse(await readFile(file, 'utf8')).entries).toHaveLength(1);
    await expect(readFile(`${file}.tmp`)).rejects.toThrow();
  });
});
