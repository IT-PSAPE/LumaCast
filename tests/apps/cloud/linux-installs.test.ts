import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { suiteApp, type InstallArtifact } from '@lumacast/suite';
import type { ExecResult, PlatformAdapterDeps } from '../../../apps/cloud/main/platform/adapter';
import { createLinuxPlatformAdapter } from '../../../apps/cloud/main/platform/linux';

const APPS = '/home/demo/Applications';
const TODAY = 'https://github.com/IT-PSAPE/LumaCast#readme';
const FORMER = 'https://github.com/IT-PSAPE/cast-interface#readme';
const recast = suiteApp('recast');

/** `packages`: what `dpkg-query -W` prints per package, or null on a system without dpkg. */
function machine(options: { packages?: Record<string, string> | null; files?: string[]; pkexec?: number; chmod?: () => Promise<void> } = {}) {
  const { packages = {}, pkexec = 0 } = options;
  const files = new Set(options.files);
  const commands: string[][] = [];
  const adapter = createLinuxPlatformAdapter({
    env: { platform: 'linux', arch: 'x64', homeDir: '/home/demo', appDataDir: '/home/demo/.config', downloadsDir: '/tmp/downloads' },
    exec: async (file: string, args: readonly string[]): Promise<ExecResult> => {
      commands.push([file, ...args]);
      if (file === 'dpkg-query') {
        if (packages === null) throw Object.assign(new Error('spawn dpkg-query ENOENT'), { code: 'ENOENT' });
        const line = packages[args.at(-1)!];
        return line ? { code: 0, stdout: `${line}\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'dpkg-query: no packages found matching' };
      }
      if (file === 'dpkg-deb') return { code: 0, stdout: 'recast\n', stderr: '' };
      if (file === 'pkexec') return { code: pkexec, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    },
    fs: {
      exists: async (target: string) => files.has(target), isFile: async (target: string) => files.has(target),
      readDir: async (dir: string) => [...files].filter((file) => path.posix.dirname(file) === dir).map((file) => path.posix.basename(file)),
      readFile: async () => { throw new Error('unreadable'); }, realPath: async (target: string) => target,
      mkdir: async () => {}, chmod: options.chmod ?? (async () => {}),
      copyFile: async (_from: string, to: string) => { files.add(to); },
      rename: async (from: string, to: string) => { files.delete(from); files.add(to); },
      remove: async (target: string) => { files.delete(target); }, trash: async (target: string) => { files.delete(target); },
    },
  } as unknown as PlatformAdapterDeps);
  return { adapter, files, commands };
}

const artifact = (kind: InstallArtifact['kind'], name: string): InstallArtifact =>
  ({ kind, name, url: `https://example.invalid/${name}`, size: 1, sha512: Buffer.alloc(64).toString('base64') });

describe('a deb package', () => {
  it("is not taken for today's Recast when it is the retired one of the same name", async () => {
    const old = machine({ packages: { recast: `installed\t0.1.4\t${FORMER}` }, files: ['/opt/Recast/recast'] });
    expect(await old.adapter.discover(recast)).toBeNull();
    const today = machine({ packages: { recast: `installed\t0.1.1\t${TODAY}` }, files: ['/opt/Recast/recast'] });
    expect(await today.adapter.discover(recast)).toMatchObject({ version: '0.1.1', scope: 'system' });
  });

  it('still finds a LumaCast from before the repository was renamed', async () => {
    const { adapter } = machine({ packages: { lumacast: `installed\t0.1.5\t${FORMER}` }, files: ['/opt/LumaCast/lumacast'] });
    expect(await adapter.discover(suiteApp('cast'))).toMatchObject({ version: '0.1.5' });
  });

  it('is not installed once it is removed, or its folder is gone', async () => {
    const removed = machine({ packages: { recast: `config-files\t0.1.1\t${TODAY}` }, files: ['/opt/Recast/recast'] });
    expect(await removed.adapter.discover(recast)).toBeNull();
    const gone = machine({ packages: { recast: `installed\t0.1.1\t${TODAY}` } });
    expect(await gone.adapter.discover(recast)).toBeNull();
  });

  it('is not installed over the retired Recast, which dpkg would replace unasked', async () => {
    const { adapter, commands } = machine({ packages: { recast: `installed\t0.1.4\t${FORMER}` }, files: ['/opt/Recast/recast'] });
    await expect(adapter.install({ app: recast, artifact: artifact('linux-deb', 'Recast-0.1.1-amd64-linux.deb'), artifactPath: '/tmp/downloads/a.deb', scope: 'system' }))
      .rejects.toThrow('Remove it first, then install Recast.');
    expect(commands.map(([file]) => file)).not.toContain('pkexec');
  });

  it('ends a removal as cancelled when the password prompt is closed', async () => {
    const { adapter } = machine({ packages: { recast: `installed\t0.1.1\t${TODAY}` }, files: ['/opt/Recast/recast'], pkexec: 126 });
    const installed = await adapter.discover(recast);
    await expect(adapter.uninstall({ app: recast, installed, removeUserData: false })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('an AppImage', () => {
  it("is recognised by the name today's builds have, and the retired Recast's is left alone", async () => {
    const { adapter, files } = machine({ packages: null, files: [`${APPS}/Recast-0.1.4-linux.AppImage`] });
    expect(await adapter.discover(recast)).toBeNull();
    const name = 'Recast-0.1.1-x86_64-linux.AppImage';
    await adapter.install({ app: recast, artifact: artifact('linux-appimage', name), artifactPath: '/tmp/downloads/a', scope: 'user' });
    expect(await adapter.discover(recast)).toMatchObject({ version: '0.1.1', location: `${APPS}/${name}` });
    expect([...files]).toContain(`${APPS}/Recast-0.1.4-linux.AppImage`);
  });

  it('goes back to the downloads when it cannot be put in place', async () => {
    const { adapter, files } = machine({ packages: null, files: ['/tmp/downloads/a'], chmod: async () => { throw new Error('read-only'); } });
    await expect(adapter.install({ app: recast, artifact: artifact('linux-appimage', 'Recast-0.1.1-x86_64-linux.AppImage'), artifactPath: '/tmp/downloads/a', scope: 'user' })).rejects.toThrow('read-only');
    expect([...files]).toEqual(['/tmp/downloads/a']);
  });

  it('is the installed version when it is newer than the deb', async () => {
    const { adapter } = machine({ packages: { lumacast: `installed\t0.6.0\t${TODAY}` }, files: ['/opt/LumaCast/lumacast', `${APPS}/LumaCast-0.7.0-linux.AppImage`] });
    expect(await adapter.discover(suiteApp('cast'))).toMatchObject({ version: '0.7.0', scope: 'user' });
  });
});
