import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { canOpenFiles, createInstalledApps, createSpawnDetached, type ExecResult, type InstalledAppsEnv } from '@lumacast/installed-apps';
import { suiteApp, type InstalledApp } from '@lumacast/suite';

const recast = suiteApp('recast');
const env = (platform: InstalledAppsEnv['platform']): InstalledAppsEnv => ({ platform, arch: 'x64', homeDir: '/home/me', appDataDir: 'C:\\Users\\me\\AppData\\Roaming' });
const copy = (version: string, location = ''): InstalledApp => ({ app: 'recast', version, location, scope: 'user' });
afterEach(() => vi.unstubAllEnvs());

function computer(platform: InstalledAppsEnv['platform'], answer: ExecResult = { code: 0, stdout: '', stderr: '' }) {
  const exec = vi.fn(async (_file: string, _args: readonly string[]) => answer);
  const spawnDetached = vi.fn(async (_file: string, _args: readonly string[]) => undefined);
  return { exec, spawnDetached, apps: createInstalledApps(env(platform), { exec, spawnDetached }) };
}

it.each([['0.1.3', false], ['0.1.4', true], ['0.2.0', true], ['', false], ['unknown', false]])('Recast %s opens files: %s', (version, opens) => {
  expect(canOpenFiles(recast, copy(version))).toBe(opens);
  expect(canOpenFiles(suiteApp('flux'), copy('9.0.0'))).toBe(false);
});

it('hands a file to the program itself on Windows', async () => {
  const { apps, exec, spawnDetached } = computer('win32');
  const file = 'D:\\Services & more\\Sunday "10%PATH%".webm';
  await apps.open(recast, copy('0.1.4', 'C:\\Users\\me\\AppData\\Local\\Programs\\Recast'), [file]);
  expect(spawnDetached).toHaveBeenCalledExactlyOnceWith('C:\\Users\\me\\AppData\\Local\\Programs\\Recast\\Recast.exe', [file]);
  expect(exec).not.toHaveBeenCalled();
});

it('opens a file with the copy that was found on macOS and says when that fails', async () => {
  const { apps, exec } = computer('darwin');
  await apps.open(recast, copy('0.1.4', '/Applications/Recast.app'), ['/Movies/$(a) b.mp4']);
  expect(exec).toHaveBeenCalledExactlyOnceWith('open', ['-a', '/Applications/Recast.app', '/Movies/$(a) b.mp4']);
  const failing = computer('darwin', { code: 1, stdout: '', stderr: 'no application' }).apps;
  await expect(failing.open(recast, copy('0.1.4'), ['/a.mp4'])).rejects.toThrow('no application');
});

it('hands a file to the AppImage or the package on Linux', async () => {
  const { apps, spawnDetached } = computer('linux');
  await apps.open(recast, copy('0.1.4', '/home/me/Applications/Recast-0.1.4-x86_64-linux.AppImage'), ['/v/a b.webm']);
  await apps.open(recast, copy('0.1.4', '/opt/Recast'), ['/v/a b.webm']);
  expect(spawnDetached.mock.calls).toEqual([
    ['/home/me/Applications/Recast-0.1.4-x86_64-linux.AppImage', ['/v/a b.webm']], ['/opt/Recast/recast', ['/v/a b.webm']],
  ]);
});

it.skipIf(process.platform === 'win32')('starts a program without this one\'s AppImage and Electron settings', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'installed-apps-'));
  try {
    const program = path.join(folder, 'program');
    await writeFile(program, `#!/bin/sh\necho "$1|$APPIMAGE|$ELECTRON_RENDERER_URL|$KEPT|$(pwd -P)" > "${folder}/part" && mv "${folder}/part" "${folder}/out"\n`);
    await chmod(program, 0o755);
    vi.stubEnv('APPIMAGE', '/cast.AppImage');
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    vi.stubEnv('KEPT', 'yes');
    await createSpawnDetached()(program, ['a "b" $HOME']);
    const said = await vi.waitFor(() => readFile(path.join(folder, 'out'), 'utf8'), 5000);
    expect(said.trim()).toMatch(/^a "b" \$HOME\|\|\|yes\|.*installed-apps-/);
    await expect(createSpawnDetached()(path.join(folder, 'gone'), [])).rejects.toThrow('ENOENT');
  } finally { await rm(folder, { recursive: true, force: true }); }
});
