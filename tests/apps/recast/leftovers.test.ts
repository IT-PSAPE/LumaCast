import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runExport } from '../../../apps/recast/main/export-queue';
import { Leftovers } from '../../../apps/recast/main/leftovers';

let root: string;
let note: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'recast-left-')); note = path.join(root, 'data', 'unfinished.json'); });
afterEach(() => rm(root, { recursive: true, force: true }));

const there = (file: string) => access(file).then(() => true, () => false);
const noted = async () => (JSON.parse(await readFile(note, 'utf8')) as { folders: string[] }).folders;
async function unfinished(name: string): Promise<string> {
  const folder = path.join(root, name);
  await mkdir(path.join(folder, '0'), { recursive: true });
  await writeFile(path.join(folder, '0', 'output.mp4'), 'half');
  return folder;
}

describe('what a crash leaves behind', () => {
  it('is removed at the next start', async () => {
    const folder = await unfinished('.recast-aB3dE6');
    const other = await unfinished('.recast-zzzzzz');
    await new Leftovers(note).add(folder);
    await new Leftovers(note).clear();
    expect([await there(folder), await there(other)]).toEqual([false, true]);
    expect(await noted()).toEqual([]);
  });

  it('is never anything but a folder an export made', async () => {
    const mine = await unfinished('Holiday');
    const linked = path.join(root, '.recast-linked');
    await symlink(mine, linked);
    await mkdir(path.dirname(note), { recursive: true });
    await writeFile(note, JSON.stringify({ folders: [mine, root, linked, '.recast-aB3dE6', 7, null] }));
    await new Leftovers(note).clear();
    expect(await there(path.join(mine, '0', 'output.mp4'))).toBe(true);
    await writeFile(note, 'damaged');
    await new Leftovers(note).clear();
  });

  it('waits for a drive that is away', async () => {
    const away = path.join(root, 'Drive', '.recast-aB3dE6');
    await new Leftovers(note).add(away);
    await new Leftovers(note).clear();
    expect(await noted()).toEqual([away]);
    await unfinished(path.join('Drive', '.recast-aB3dE6'));
    await new Leftovers(note).clear();
    expect([await there(away), await noted()]).toEqual([false, []]);
  });

  it('is noted before anything is written, and forgotten when the export ends', async () => {
    const saved = path.join(root, 'Saved');
    await mkdir(saved);
    let during: string[] = [];
    const source = path.join(root, 'a.txt');
    await writeFile(source, '');
    const file = { id: 'a', path: source, modified: 0, closed: new AbortController(), info: { id: 'a', name: 'a.txt', bytes: 0, extension: 'txt', kind: 'other' as const, playable: false } };
    file.modified = statSync(source).mtimeMs;
    await runExport([{ files: [file], weight: 1, work: async () => { during = await noted(); throw new Error('no'); } }],
      { folder: saved, signal: new AbortController().signal, send: () => undefined, leftovers: new Leftovers(note) });
    expect(during).toHaveLength(1);
    expect(path.dirname(during[0]!)).toBe(saved);
    expect([await noted(), await readdir(saved)]).toEqual([[], []]);
  });
});
