import { describe, expect, it } from 'vitest';
import { describeLibraryFailure } from '../../../apps/cast/main/persistence/library-failure';
import { FutureSchemaVersionError } from '../../../packages/persistence-sqlite/src/migrations/runner';

const context = { appName: 'LumaCast', databasePath: '/data/lumacast.sqlite', logPath: '/logs/main.log' };
const sqliteError = (message: string) => Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR' });

describe('library failure message', () => {
  it('tells the operator why the library cannot be used and where it is', () => {
    expect(describeLibraryFailure(new FutureSchemaVersionError(9, 7), context)).toEqual({
      message: 'This library was saved by a newer version of LumaCast.',
      detail: 'Install the latest version of LumaCast to open it.\n\nLibrary: /data/lumacast.sqlite\nLog: /logs/main.log',
    });
    expect(describeLibraryFailure(sqliteError('database is locked'), context).message).toBe('LumaCast can\'t open its library because it is in use.');
    expect(describeLibraryFailure(sqliteError('database or disk is full'), context).message).toBe('LumaCast can\'t save its library because the disk is full.');
    expect(describeLibraryFailure(sqliteError('attempt to write a readonly database'), context).message).toBe('LumaCast can\'t write to its library.');
  });

  it('falls back to the original error and leaves out a missing log', () => {
    expect(describeLibraryFailure('file is not a database', { ...context, logPath: null })).toEqual({
      message: 'LumaCast can\'t use its library and needs to quit.',
      detail: 'file is not a database\n\nLibrary: /data/lumacast.sqlite',
    });
  });
});
