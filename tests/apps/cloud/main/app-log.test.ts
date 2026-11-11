import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRotatingLog, describeError } from '../../../../apps/cloud/main/app-log';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lumacloud-log-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const lines = async (file = 'cloud.log') =>
  (await readFile(path.join(dir, file), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);

describe('createRotatingLog', () => {
  it('writes one JSON object per line with ts, level and event, creating the directory', async () => {
    const nested = path.join(dir, 'logs', 'deep');
    const log = createRotatingLog({ directory: nested, now: () => new Date('2026-01-02T03:04:05.000Z') });
    log.info('operation.queued', { id: 'op-1', app: 'cast' });
    log.error('operation.failed', { id: 'op-1', message: 'boom' });
    const written = (await readFile(path.join(nested, 'cloud.log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(written).toEqual([
      { id: 'op-1', app: 'cast', ts: '2026-01-02T03:04:05.000Z', level: 'info', event: 'operation.queued' },
      { id: 'op-1', message: 'boom', ts: '2026-01-02T03:04:05.000Z', level: 'error', event: 'operation.failed' },
    ]);
  });

  it('does not let a field override ts, level or event', async () => {
    const log = createRotatingLog({ directory: dir, now: () => new Date(0) });
    log.warn('real', { level: 'info', event: 'fake', ts: 'x' });
    const [entry] = await lines();
    expect(entry).toMatchObject({ level: 'warn', event: 'real', ts: new Date(0).toISOString() });
  });

  it('rotates at the size cap and keeps at most three files, dropping the oldest', async () => {
    const log = createRotatingLog({ directory: dir, maxBytes: 200, maxFiles: 3 });
    for (let index = 0; index < 20; index += 1) log.info('tick', { index, pad: 'x'.repeat(40) });
    const files = (await readdir(dir)).sort();
    expect(files).toEqual(['cloud.log', 'cloud.log.1', 'cloud.log.2']);
    // Newest entries are in the active file, older ones in higher suffixes.
    const active = await lines('cloud.log');
    const older = await lines('cloud.log.1');
    const oldest = await lines('cloud.log.2');
    expect(active.at(-1)!.index).toBe(19);
    expect(older.at(-1)!.index).toBeLessThan(active[0]!.index as number);
    expect(oldest.at(-1)!.index).toBeLessThan(older[0]!.index as number);
    // Early entries have been dropped.
    const all = [...oldest, ...older, ...active].map((entry) => entry.index);
    expect(all).not.toContain(0);
    for (const file of files) expect((await readFile(path.join(dir, file))).length).toBeLessThanOrEqual(200);
  });

  it('continues an existing file across restarts and rotates based on its on-disk size', async () => {
    await writeFile(path.join(dir, 'cloud.log'), `${JSON.stringify({ old: true })}\n`.repeat(30));
    const log = createRotatingLog({ directory: dir, maxBytes: 400 });
    log.info('after-restart');
    expect((await readdir(dir)).sort()).toEqual(['cloud.log', 'cloud.log.1']);
    expect(await lines('cloud.log')).toHaveLength(1);
  });

  it('never throws when the log directory cannot be created', async () => {
    // A regular file where a directory is needed makes every write fail.
    await writeFile(path.join(dir, 'blocked'), 'file');
    const log = createRotatingLog({ directory: path.join(dir, 'blocked', 'logs') });
    expect(() => log.info('first')).not.toThrow();
    expect(() => log.error('second')).not.toThrow();
  });
});

describe('describeError', () => {
  it('keeps name, message and string code, and drops the stack', () => {
    const error = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    expect(describeError(error)).toEqual({ name: 'Error', message: 'disk full', code: 'ENOSPC' });
  });

  it('stringifies non-errors', () => {
    expect(describeError('plain')).toEqual({ message: 'plain' });
  });
});
