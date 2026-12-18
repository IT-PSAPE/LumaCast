import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SqliteDatabase } from './sqlite';
import { CastRepository } from './store';
import type { RepositoryOptions } from './store';

const TEMP_PREFIX = 'lumacast-test-';

export interface TestRepositoryPaths {
  root: string;
  dbPath: string;
  userDataPath: string;
  documentsPath: string;
}

export interface TestRepositoryHandle {
  repository: CastRepository;
  paths: TestRepositoryPaths;
  close: () => void;
  reopen: () => CastRepository;
  cleanup: (target?: string) => void;
}

/**
 * The repository's connection, for tests that assert on SQL or inject faults.
 * `db` is private on purpose; this is the one place tests are allowed past it.
 */
export function repositoryDatabase(repository: CastRepository): SqliteDatabase {
  return (repository as unknown as { db: SqliteDatabase }).db;
}

function closeRepository(repository: CastRepository): void {
  repositoryDatabase(repository).close();
}

function isSafeCleanupTarget(target: string): boolean {
  const resolved = path.resolve(target);
  const parent = path.dirname(resolved);

  if (resolved === path.parse(resolved).root) return false;
  if (resolved === path.resolve(os.homedir())) return false;
  if (resolved === path.resolve(process.cwd())) return false;
  if (resolved === path.resolve(os.tmpdir())) return false;
  if (parent !== path.resolve(os.tmpdir())) return false;

  let realTarget: string;
  let realParent: string;
  try {
    realTarget = fs.realpathSync(resolved);
    realParent = fs.realpathSync(parent);
  } catch {
    return false;
  }
  if (realTarget === realParent) return false;
  if (!realTarget.startsWith(realParent + path.sep)) return false;

  return true;
}

export interface CreateTestRepositoryOptions {
  /** Pass `false` to open a database with no starter onboarding content seeded. Defaults to true. */
  seed?: boolean;
}

export function createTestRepository(options: CreateTestRepositoryOptions = {}): TestRepositoryHandle {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
  const repositoryOptions: RepositoryOptions = {
    dbPath: path.join(root, 'lumacast.sqlite'),
    userDataPath: root,
    documentsPath: path.join(root, 'documents'),
    seed: options.seed,
  };

  let repository = new CastRepository(repositoryOptions);
  let closed = false;

  const handle: TestRepositoryHandle = {
    repository,
    paths: {
      root,
      dbPath: repositoryOptions.dbPath,
      userDataPath: repositoryOptions.userDataPath,
      documentsPath: repositoryOptions.documentsPath,
    },
    close: () => {
      closeRepository(handle.repository);
      closed = true;
    },
    reopen: () => {
      repository = new CastRepository(repositoryOptions);
      handle.repository = repository;
      closed = false;
      return repository;
    },
    cleanup: (target?: string) => {
      const resolvedTarget = target === undefined ? root : path.resolve(target);
      if (resolvedTarget !== path.resolve(root)) {
        throw new Error('cleanup: refuses a caller-supplied replacement path');
      }
      if (!closed) {
        throw new Error('cleanup: repository must be closed before cleanup');
      }
      if (!isSafeCleanupTarget(resolvedTarget)) {
        throw new Error('cleanup: refuses unsafe target');
      }
      fs.rmSync(resolvedTarget, { recursive: true, force: true });
    },
  };

  return handle;
}
