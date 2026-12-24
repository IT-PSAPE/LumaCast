import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishWithoutReplacing, safeName } from '@lumacast/media-tools';

const linking = vi.hoisted(() => ({ fails: undefined as string | undefined }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const link: typeof real.link = (...paths) => (linking.fails
    ? Promise.reject(Object.assign(new Error('link'), { code: linking.fails })) : real.link(...paths));
  return { ...real, link, default: { ...real, link } };
});

let folder: string;
let temporary: string;
const content = randomBytes(3_000_000);
beforeEach(async () => {
  linking.fails = undefined;
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'publish-'));
  temporary = path.join(folder, '.working');
  await fs.writeFile(temporary, content);
});
afterEach(() => fs.rm(folder, { recursive: true, force: true }));

describe('publishWithoutReplacing', () => {
  it.each([undefined, 'EXDEV'])('never replaces a file (link error: %s)', async (fails) => {
    linking.fails = fails;
    await fs.writeFile(path.join(folder, 'clip.mp4'), 'mine');
    const names = [];
    for (let i = 0; i < 2; i++) names.push((await publishWithoutReplacing(temporary, folder, 'clip', 'mp4')).name);
    expect(names).toEqual(['clip (2).mp4', 'clip (3).mp4']);
    expect(await fs.readFile(path.join(folder, 'clip.mp4'), 'utf8')).toBe('mine');
    const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
    expect(hash(await fs.readFile(path.join(folder, 'clip (3).mp4')))).toBe(hash(content));
  });

  it('removes a copy that was stopped', async () => {
    linking.fails = 'ENOTSUP';
    const controller = new AbortController();
    const publishing = publishWithoutReplacing(temporary, folder, 'clip', 'mp4', controller.signal);
    setImmediate(() => controller.abort());
    await expect(publishing).rejects.toMatchObject({ name: 'AbortError' });
    expect(await fs.readdir(folder)).toEqual(['.working']);
  });

  it('passes on other faults', async () => {
    await expect(publishWithoutReplacing(temporary, path.join(folder, 'gone'), 'clip', 'mp4')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('safeName', () => {
  it.each([['a/b:c?', 'a_b_c_'], [' .hidden. ', 'hidden'], ['CON', '_CON'], ['nul.txt', '_nul.txt'], ['...', 'file'], ['Zoë – part 2', 'Zoë – part 2']])(
    '%j becomes %j', (input, output) => { expect(safeName(input)).toBe(output); });
  it('keeps long names within what a disk accepts, without cutting a character', () => {
    const name = safeName('🎬é'.repeat(100));
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
    expect(name).not.toContain('\ufffd');
  });
});
