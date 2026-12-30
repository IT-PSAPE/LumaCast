import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { systemProgram } from '@lumacast/installed-apps';
import type { HostPlatform } from '@lumacast/suite';
import type { PlatformEnv } from '../../../apps/cloud/main/platform/adapter';
import { createNodePlatformDeps } from '../../../apps/cloud/main/platform/node-deps';

const folder = path.resolve(__dirname, '../../../apps/cloud/main/platform');
const discovery = path.resolve(__dirname, '../../../packages/installed-apps/src');

/** Every program an adapter names must have a fixed place, or the adapter cannot run it. */
it.each<[HostPlatform, string[], RegExp]>([
  ['darwin', [`${folder}/darwin.ts`, `${discovery}/mac.ts`], /^\/usr\/s?bin\/[a-z]+$/],
  ['linux', [`${folder}/linux.ts`, `${discovery}/linux.ts`], /^\/usr\/bin\/[a-z-]+$/],
  ['win32', [`${folder}/win32.ts`, `${discovery}/windows.ts`], /^D:\\Windows\\System32\\.+\.exe$/],
])('finds every program the %s adapter runs without searching for it', (platform, files, place) => {
  const signature = readFileSync(path.join(folder, 'signature.ts'), 'utf8');
  const [mac, windows] = [signature.slice(0, signature.indexOf('inspectWindowsFile')), signature.slice(signature.indexOf('inspectWindowsFile'))];
  const source = files.map((file) => readFileSync(file, 'utf8')).join('\n') + (platform === 'darwin' ? mac : platform === 'win32' ? windows : '');
  const programs = [...source.matchAll(/\bexec\(\s*'([^']+)'/g)].map((match) => match[1]!);
  expect(programs.length).toBeGreaterThan(3);
  for (const program of programs) expect(systemProgram(platform, program, 'D:\\Windows')).toMatch(place);
});

it('runs a full path as it is and refuses any other name', async () => {
  expect(systemProgram('win32', 'C:\\Programs\\setup.exe')).toBe('C:\\Programs\\setup.exe');
  expect(systemProgram('linux', '/opt/app')).toBe('/opt/app');
  expect(() => systemProgram('win32', 'setup.exe')).toThrow('Refusing to search');
  const { exec } = createNodePlatformDeps({ platform: 'linux' } as PlatformEnv, async () => {});
  await expect(exec('sh', [])).rejects.toThrow('Refusing to search');
});
