// @vitest-environment node
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { backupBeforeRewrite, migrateDocument, type MigrationSet } from '../../../../packages/stream-host/src/schema-migration';

const set: MigrationSet = {
  label: 'test document',
  currentVersion: 3,
  steps: {
    1: (doc) => ({ ...doc, renamed: doc.old }),
    2: (doc) => ({ ...doc, extra: true }),
  },
};

describe('schema migration', () => {
  it('runs each step in order and stamps the version', () => {
    const result = migrateDocument({ version: 1, old: 'x' }, set);
    expect(result).toEqual({ document: { version: 3, old: 'x', renamed: 'x', extra: true }, fromVersion: 1, migrated: true });
  });
  it('leaves current documents alone', () => {
    const doc = { version: 3 };
    expect(migrateDocument(doc, set)).toEqual({ document: doc, fromVersion: 3, migrated: false });
  });
  it('rejects future versions with a clear error', () => {
    expect(() => migrateDocument({ version: 4 }, set)).toThrow(/saved by a newer version \(format \d+\)\. Update the app to open it\./);
  });
  it('rejects malformed and unmigratable documents', () => {
    expect(() => migrateDocument(null, set)).toThrow(/not in a supported format/);
    expect(() => migrateDocument({ version: '1' }, set)).toThrow(/not in a supported format/);
    expect(() => migrateDocument({ version: 0 }, set)).toThrow(/not in a supported format/);
    expect(() => migrateDocument({ version: 1 }, { ...set, steps: {} })).toThrow(/cannot be upgraded/);
  });
  it('does not mutate its input', () => {
    const doc = { version: 1, old: 1 };
    migrateDocument(doc, set);
    expect(doc).toEqual({ version: 1, old: 1 });
  });
  it('backs up once and keeps the first backup', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'migrate-'));
    const file = path.join(dir, 'a.json');
    await writeFile(file, 'first');
    const backup = await backupBeforeRewrite(file, 1);
    await writeFile(file, 'second');
    await backupBeforeRewrite(file, 1);
    expect(backup).toBe(`${file}.v1.bak`);
    expect(await readFile(backup, 'utf8')).toBe('first');
  });
});
