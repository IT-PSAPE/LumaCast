import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RecoveryStore, recoveryFileKey } from '../../../../apps/chord/main/recovery-store';
import { createEmptyProject } from '../../../../apps/chord/shared/project-schema';
import type { ProjectDocument } from '../../../../apps/chord/shared/project';

function document(id: string, title: string, path: string | null = null): ProjectDocument {
  return { project: { ...createEmptyProject('2026-01-01T00:00:00.000Z', id), title }, path };
}

describe('apps/chord RecoveryStore', () => {
  let dir: string;
  let tick: number;
  let store: RecoveryStore;

  beforeEach(() => {
    dir = path.join(mkdtempSync(path.join(tmpdir(), 'lumachord-recovery-')), 'recovery');
    tick = 0;
    store = new RecoveryStore(dir, () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString());
  });
  afterEach(() => rmSync(path.dirname(dir), { recursive: true, force: true }));

  it('lists nothing before anything was written (no directory yet)', async () => {
    await expect(store.list()).resolves.toEqual([]);
  });

  it('round-trips a document, including its path and unsaved edits', async () => {
    const doc = document('doc-1', 'Draft', '/Users/me/song.lumachord');
    await store.write(doc);

    await expect(store.read('doc-1')).resolves.toEqual({ project: doc.project, path: '/Users/me/song.lumachord' });
    await expect(store.list()).resolves.toEqual([
      { id: 'doc-1', title: 'Draft', path: '/Users/me/song.lumachord', savedAt: '2026-01-01T00:00:00.000Z' },
    ]);
  });

  it('keeps one snapshot per document and replaces it on each write', async () => {
    await store.write(document('doc-1', 'v1'));
    await store.write(document('doc-1', 'v2'));

    const entries = await store.list();
    expect(entries.map((entry) => entry.title)).toEqual(['v2']);
    expect(readdirSync(dir).filter((name) => name.endsWith('.recovery.json'))).toHaveLength(1);
  });

  it('keeps documents from several windows apart, newest first, and clears them independently', async () => {
    await store.write(document('window-a', 'A'));
    await store.write(document('window-b', 'B'));
    await store.write(document('window-c', 'C'));
    await store.write(document('window-a', 'A edited')); // newest now

    expect((await store.list()).map((entry) => entry.title)).toEqual(['A edited', 'C', 'B']);

    await store.clear('window-c');
    expect((await store.list()).map((entry) => entry.id)).toEqual(['window-a', 'window-b']);
    await expect(store.read('window-b')).resolves.not.toBeNull();
    await expect(store.read('window-c')).resolves.toBeNull();
  });

  it('clearing a document that has no snapshot is not an error', async () => {
    await expect(store.clear('never-written')).resolves.toBeUndefined();
  });

  it('never lets an older write finish after a clear of the same document', async () => {
    const writing = store.write(document('doc-1', 'Draft'));
    const clearing = store.clear('doc-1');
    await Promise.all([writing, clearing]);
    await expect(store.list()).resolves.toEqual([]);
  });

  it('leaves no temporary files behind', async () => {
    await store.write(document('doc-1', 'Draft'));
    expect(readdirSync(dir).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('drops a corrupt snapshot instead of offering it forever', async () => {
    await store.write(document('good', 'Good'));
    writeFileSync(path.join(dir, 'broken.recovery.json'), '{"truncated');
    writeFileSync(path.join(dir, 'wrong-shape.recovery.json'), JSON.stringify({ version: 1 }));

    expect((await store.list()).map((entry) => entry.id)).toEqual(['good']);
    expect(readdirSync(dir).sort()).toEqual(['good.recovery.json']);
  });

  it('rejects, and removes, a snapshot whose project no longer validates', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'bad.recovery.json'), JSON.stringify({
      version: 1, id: 'bad', savedAt: '2026-01-01T00:00:00.000Z', path: null, project: { title: 'Bad' },
    }));
    await expect(store.read('bad')).resolves.toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('hashes project ids that are not filename-safe so they cannot escape the directory', async () => {
    const hostile = '../../etc/passwd';
    expect(recoveryFileKey(hostile)).toMatch(/^h-[0-9a-f]{40}$/);
    expect(recoveryFileKey('3f0c-AB_9')).toBe('3f0c-AB_9');

    await store.write(document(hostile, 'Hostile'));
    expect(readdirSync(dir).every((name) => !name.includes('..') && !name.includes('/'))).toBe(true);
    await expect(store.read(hostile)).resolves.not.toBeNull();
    expect((await store.list())[0]?.id).toBe(hostile);
  });
});
