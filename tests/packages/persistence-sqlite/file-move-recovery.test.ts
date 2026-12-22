import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CastRepository } from '@lumacast/persistence-sqlite';
import { SqliteFileRollbackError } from '../../../packages/persistence-sqlite/src/sqlite-file-moves';

// Real file operations on Windows runners can exceed Vitest's five-second default.
if (process.platform === 'win32') vi.setConfig({ testTimeout: 20_000 });

function withLibrary(test: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-file-moves-'));
  try {
    test(root);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function openLibrary(root: string, name = 'lumacast.sqlite'): CastRepository {
  return new CastRepository({ dbPath: path.join(root, name), userDataPath: root, documentsPath: root, seed: false });
}

function readFiles(root: string): Record<string, string> {
  return Object.fromEntries(fs.readdirSync(root).sort().map((name) => [name, fs.readFileSync(path.join(root, name)).toString('base64')]));
}

describe('SQLite file moves', () => {
  it.each(['active', 'active-wal', 'active-shm', 'restore', 'restore-wal', 'restore-shm'] as const)(
    'restores the exact active project after a failed %s promotion rename',
    (failure) => withLibrary((root) => {
      const dbPath = path.join(root, 'lumacast.sqlite');
      const repository = openLibrary(root);
      try {
        repository.createItem({ type: 'presentation', title: 'Restore to' });
        const desired = repository.exportProjectBackup();
        repository.createItem({ type: 'lyric', title: 'Keep on failure' });
        const before = repository.getSnapshot();
        const original = repository.exportProjectBackup();
        const rename = fs.renameSync;
        let tempPath = '';
        let injected = false;
        const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
          if (String(source) === dbPath && String(target).includes('.prerecovery-')) {
            tempPath = path.join(root, fs.readdirSync(root).find((name) => name.startsWith('lumacast.sqlite.restore-') && name.endsWith('.sqlite'))!);
            // Checkpoint and close usually remove these files. Keep empty
            // sidecars present so every rename can be exercised deterministically.
            for (const base of [dbPath, tempPath]) {
              fs.writeFileSync(`${base}-wal`, '');
              fs.writeFileSync(`${base}-shm`, '');
            }
          }
          const expected = failure.startsWith('active') ? dbPath + failure.slice('active'.length) : tempPath + failure.slice('restore'.length);
          if (!injected && String(source) === expected) {
            injected = true;
            throw new Error(`blocked ${failure}`);
          }
          rename(source, target);
        });
        expect(() => repository.restoreProjectBackup(desired)).toThrow(`blocked ${failure}`);
        expect(injected).toBe(true);
        renameSpy.mockRestore();
        expect(repository.getSnapshot()).toEqual(before);
        expect(repository.exportProjectBackup()).toEqual(original);
        expect(fs.readdirSync(root).some((name) => name.includes('.restore-') || name.includes('.prerecovery-'))).toBe(false);
        repository.restoreProjectBackup(desired);
        expect(repository.exportProjectBackup()).toEqual(desired);
      } finally {
        repository.close();
      }
    }),
  );

  it('preserves files and does not reopen an incomplete rollback', () => withLibrary((root) => {
    const dbPath = path.join(root, 'lumacast.sqlite');
    const repository = openLibrary(root);
    repository.createItem({ type: 'lyric', title: 'Keep' });
    const desired = repository.exportProjectBackup();
    const rename = fs.renameSync;
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (String(source) === dbPath && String(target).includes('.prerecovery-')) {
        fs.writeFileSync(`${dbPath}-wal`, '');
        return rename(source, target);
      }
      if (String(source) === `${dbPath}-wal` || (String(source).includes('.prerecovery-') && String(target) === dbPath)) {
        throw new Error('blocked rename');
      }
      rename(source, target);
    });
    try {
      expect(() => repository.restoreProjectBackup(desired)).toThrow(SqliteFileRollbackError);
      expect(fs.existsSync(dbPath)).toBe(false);
      const files = fs.readdirSync(root);
      expect(files.some((name) => name.includes('.prerecovery-') && name.endsWith('.sqlite'))).toBe(true);
      expect(files.some((name) => name.includes('.restore-') && name.endsWith('.sqlite'))).toBe(true);
    } finally {
      renameSpy.mockRestore();
      repository.close();
    }
  }));

  it.each(['recast.sqlite', 'recast.sqlite-wal', 'recast.sqlite-shm', 'recast.bak-v1.sqlite', 'recast.bak-v2.sqlite'])(
    'fails startup and restores every legacy file when moving %s fails',
    (failure) => withLibrary((root) => {
      const legacy = openLibrary(root, 'recast.sqlite');
      legacy.createItem({ type: 'lyric', title: 'Legacy' });
      const original = legacy.exportProjectBackup();
      legacy.close();
      for (const name of ['recast.sqlite-wal', 'recast.sqlite-shm', 'recast.bak-v1.sqlite', 'recast.bak-v2.sqlite']) {
        fs.writeFileSync(path.join(root, name), name.endsWith('.sqlite') ? name : '');
      }
      const before = readFiles(root);
      const rename = fs.renameSync;
      const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
        if (String(source) === path.join(root, failure)) throw new Error(`blocked ${failure}`);
        rename(source, target);
      });
      expect(() => openLibrary(root)).toThrow(`blocked ${failure}`);
      renameSpy.mockRestore();
      expect(readFiles(root)).toEqual(before);
      const migrated = openLibrary(root);
      try {
        expect(migrated.exportProjectBackup()).toEqual(original);
        expect(fs.existsSync(path.join(root, 'lumacast.bak-v1.sqlite'))).toBe(true);
        expect(fs.existsSync(path.join(root, 'lumacast.bak-v2.sqlite'))).toBe(true);
      } finally {
        migrated.close();
      }
    }),
  );

  it('does not overwrite an existing migrated backup', () => withLibrary((root) => {
    const legacy = openLibrary(root, 'recast.sqlite');
    legacy.close();
    fs.writeFileSync(path.join(root, 'recast.bak-v1.sqlite'), 'legacy backup');
    fs.writeFileSync(path.join(root, 'lumacast.bak-v1.sqlite'), 'existing backup');
    const before = readFiles(root);
    expect(() => openLibrary(root)).toThrow(/already exists/);
    expect(readFiles(root)).toEqual(before);
  }));

  it('refuses to open a split legacy database after a rollback fails', () => withLibrary((root) => {
    const legacyPath = path.join(root, 'recast.sqlite');
    const targetPath = path.join(root, 'lumacast.sqlite');
    const legacy = openLibrary(root, 'recast.sqlite');
    legacy.createItem({ type: 'lyric', title: 'Legacy' });
    legacy.close();
    fs.writeFileSync(`${legacyPath}-wal`, '');
    const rename = fs.renameSync;
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (String(source) === `${legacyPath}-wal` || String(source) === targetPath) throw new Error('blocked rename');
      rename(source, target);
    });
    expect(() => openLibrary(root)).toThrow(SqliteFileRollbackError);
    renameSpy.mockRestore();
    const preserved = readFiles(root);
    expect(() => openLibrary(root)).toThrow(/legacy database files remain/);
    expect(readFiles(root)).toEqual(preserved);
  }));

  it('refuses to open a new database alongside an unmigrated legacy database', () => withLibrary((root) => {
    fs.writeFileSync(path.join(root, 'recast.sqlite'), 'legacy data');
    fs.writeFileSync(path.join(root, 'lumacast.sqlite'), 'new data');
    const before = readFiles(root);
    expect(() => openLibrary(root)).toThrow(/legacy database files remain/);
    expect(readFiles(root)).toEqual(before);
  }));
});
