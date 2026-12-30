import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { filesFromArguments, HandedFiles } from '../../../apps/recast/main/handed-files';

let folder: string;
beforeEach(async () => { folder = await mkdtemp(path.join(tmpdir(), 'recast-handed-')); });
afterEach(() => rm(folder, { recursive: true, force: true }));
async function make(name: string) {
  const file = path.join(folder, name);
  await writeFile(file, 'content');
  return file;
}

it('takes only full paths to files that exist from a command line', async () => {
  const program = await make('recast');
  const [one, two] = [await make('Sunday service (2).webm'), await make('-dash.mp4')];
  await mkdir(path.join(folder, 'folder'));
  const argv = [
    program, '--no-sandbox', `--user-data-dir=${folder}`, `--file=${one}`, '--', one, 'relative.mp4', path.relative(process.cwd(), one),
    path.join(folder, 'gone.mp4'), path.join(folder, 'folder'), `file://${one}`, 'https://example.com/a.mp4', '', `${one}\0`, two,
  ];
  expect(await filesFromArguments(argv)).toEqual([one, two]);
  expect(await filesFromArguments([program])).toEqual([]);
  expect(await filesFromArguments([])).toEqual([]);
});

it('leaves the app out when Electron runs it from source', async () => {
  const [app, video] = [await make('main.js'), await make('clip.mp4')];
  expect(await filesFromArguments(['electron', '--inspect=0', app, '--no-sandbox', video], true)).toEqual([video]);
  expect(await filesFromArguments(['electron', app], true)).toEqual([]);
});

it('keeps files until the window asks, and gives each away once', () => {
  const tell = vi.fn();
  const handed = new HandedFiles(tell);
  // Before the window is there, nobody listens.
  handed.add(['/a.mp4']);
  handed.add(['/b.mp4']);
  expect(handed.take()).toEqual(['/a.mp4', '/b.mp4']);
  expect(handed.take()).toEqual([]);
  tell.mockClear();
  handed.add([]);
  expect(tell).not.toHaveBeenCalled();
  handed.add(['/c.mp4']);
  expect(tell).toHaveBeenCalledOnce();
  expect(handed.take()).toEqual(['/c.mp4']);
});
