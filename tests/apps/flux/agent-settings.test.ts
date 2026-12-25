import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentSettingsController } from '../../../apps/flux/main/agent-settings';

let directory = '';
afterEach(() => rm(directory, { recursive: true, force: true }));

it('keeps a folder of an unplugged drive for when it is back, and refuses files', async () => {
  directory = await realpath(await mkdtemp(path.join(tmpdir(), 'flux-agent-')));
  const started: string[][] = [];
  const open = () => new AgentSettingsController({
    dataDir: path.join(directory, 'data'), token: 't', clientConfig: () => '',
    start: async ({ roots }) => { started.push(roots); return { url: 'http://127.0.0.1:1/mcp', close: async () => {} }; },
  });
  const drive = path.join(directory, 'drive'), here = path.join(directory, 'here');
  await mkdir(drive);
  await mkdir(here);
  await open().update(true, [drive, here]);
  await rename(drive, `${drive}-away`);
  const settings = open();
  await settings.restore();
  // Another change must not lose it either.
  await settings.update(true, settings.state().roots);
  expect(started.at(-1)).toEqual([drive, here]);
  expect(JSON.parse(await readFile(path.join(directory, 'data', 'settings.json'), 'utf8')).roots).toEqual([drive, here]);
  await writeFile(path.join(directory, 'file'), '');
  await expect(settings.update(true, [path.join(directory, 'file')])).rejects.toThrow('must be folders');
});
