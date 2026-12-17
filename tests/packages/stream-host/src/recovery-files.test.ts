import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discardRecoveryFile, listRecoveryFiles, recoverRecoveryFile, RECOVERY_FILE_PATTERN } from '../../../../packages/stream-host/src/recovery-files';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const VIDEO = `.lumastream-recovery-video-${ID}.webm`;
const TRACK = `.lumastream-recovery-track-2-${ID}.webm`;
let directory: string;

beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'stream-recovery-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

describe('recovery files', () => {
  it('matches only recovery names, not live temp files or user recordings', () => {
    expect(RECOVERY_FILE_PATTERN.test(VIDEO)).toBe(true);
    expect(RECOVERY_FILE_PATTERN.test(TRACK)).toBe(true);
    expect(RECOVERY_FILE_PATTERN.test(`.lumastream-${ID}-video.webm`)).toBe(false);
    expect(RECOVERY_FILE_PATTERN.test('Recording.webm')).toBe(false);
    expect(RECOVERY_FILE_PATTERN.test(`../${VIDEO}`)).toBe(false);
  });

  it('lists orphaned files newest first and tolerates a missing folder', async () => {
    await writeFile(path.join(directory, VIDEO), 'aaaa');
    await writeFile(path.join(directory, TRACK), 'bb');
    await writeFile(path.join(directory, 'Recording.webm'), 'cc');
    await utimes(path.join(directory, VIDEO), 1000, 1000);
    await utimes(path.join(directory, TRACK), 2000, 2000);
    const files = await listRecoveryFiles(directory);
    expect(files.map((file) => file.name)).toEqual([TRACK, VIDEO]);
    expect(files[1]).toMatchObject({ sizeBytes: 4 });
    expect(await listRecoveryFiles(path.join(directory, 'missing'))).toEqual([]);
  });

  it('recovers a file into a visible name without replacing an existing one', async () => {
    await writeFile(path.join(directory, VIDEO), 'aaaa');
    const first = await recoverRecoveryFile(directory, VIDEO);
    expect(first.startsWith('.')).toBe(false);
    expect(first.endsWith('.webm')).toBe(true);
    await writeFile(path.join(directory, VIDEO), 'bbbb');
    const second = await recoverRecoveryFile(directory, VIDEO);
    expect(second).not.toBe(first);
    expect((await readdir(directory)).sort()).toEqual([first, second].sort());
  });

  it('discards a recovery file and rejects names that are not recovery files', async () => {
    await writeFile(path.join(directory, VIDEO), 'aaaa');
    await writeFile(path.join(directory, 'Recording.webm'), 'keep');
    await discardRecoveryFile(directory, VIDEO);
    expect(await readdir(directory)).toEqual(['Recording.webm']);
    await expect(discardRecoveryFile(directory, 'Recording.webm')).rejects.toThrow('not a recovery file');
    await expect(recoverRecoveryFile(directory, '../x.webm')).rejects.toThrow('not a recovery file');
  });
});
