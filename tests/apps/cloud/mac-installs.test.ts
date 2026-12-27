import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { suiteApp, type InstallArtifact } from '@lumacast/suite';
import type { PlatformAdapterDeps } from '../../../apps/cloud/main/platform/adapter';
import { createDarwinPlatformAdapter, elevatedSwapScript } from '../../../apps/cloud/main/platform/darwin';

const TARGET = '/Applications/Recast.app';
const PLIST = 'Contents/Info.plist';
const recast = suiteApp('recast');
const artifact: InstallArtifact = { kind: 'mac-zip', name: 'Recast-0.1.1-arm64-mac.zip', url: 'https://example.invalid/r.zip', size: 1, sha512: Buffer.alloc(64).toString('base64') };

const plist = (bundleId: string, version: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleDisplayName</key><string>Recast</string>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
</dict></plist>`;

function mac(bundles: Record<string, string>, running: string[] = []) {
  const files = new Map(Object.entries(bundles).map(([bundle, xml]) => [`${bundle}/${PLIST}`, xml]));
  const under = (target: string) => [...files.keys()].filter((file) => file === target || file.startsWith(`${target}/`));
  const journal: string[] = [];
  const adapter = createDarwinPlatformAdapter({
    env: { platform: 'darwin', arch: 'arm64', homeDir: '/Users/demo', appDataDir: '/Users/demo/Library/Application Support', downloadsDir: '/tmp/downloads' },
    exec: async (file: string, args: readonly string[]) => {
      if (file === 'ditto') files.set(`${args[3]}/Recast.app/${PLIST}`, plist('com.lumacast.recast', '0.1.1'));
      if (file === 'pgrep') return { code: running.some((bundle) => args[1]!.replaceAll('\\', '').startsWith(`${bundle}/`)) ? 0 : 1, stdout: '', stderr: '' };
      if (file === 'codesign') return { code: 1, stdout: '', stderr: 'code object is not signed at all' };
      return { code: 0, stdout: '', stderr: '' };
    },
    journal: { begin: async (entry: { id: string }) => { journal.push(entry.id); }, end: async () => { journal.pop(); }, pending: () => [] },
    fs: {
      exists: async (target: string) => under(target).length > 0, writable: async () => true, mkdir: async () => {},
      readFile: async (target: string) => { const text = files.get(target); if (text === undefined) throw new Error('ENOENT'); return text; },
      readDir: async (dir: string) => [...new Set(under(dir).map((file) => file.slice(dir.length + 1).split('/')[0]!))],
      rename: async (from: string, to: string) => { for (const file of under(from)) { files.set(to + file.slice(from.length), files.get(file)!); files.delete(file); } },
      remove: async (target: string) => { for (const file of under(target)) files.delete(file); },
      trash: async (target: string) => { for (const file of under(target)) files.delete(file); },
    },
  } as unknown as PlatformAdapterDeps);
  const apps = () => [...files.keys()].map((file) => path.posix.dirname(path.posix.dirname(file))).sort();
  return { adapter, files, apps, journal };
}

const request = { app: recast, artifact, artifactPath: '/tmp/downloads/r.zip', scope: 'system' as const };

it('is not installed when another bundle, or a broken one, has its name', async () => {
  expect(await mac({ [TARGET]: plist('com.recast.app', '0.1.4') }).adapter.discover(recast)).toBeNull();
  expect(await mac({ [`${TARGET}/Contents/leftover`]: '' }).adapter.discover(recast)).toBeNull();
  expect(await mac({ [TARGET]: plist('com.lumacast.recast', '0.1.1') }).adapter.discover(recast)).toMatchObject({ version: '0.1.1' });
});

describe('installing where the retired Recast is', () => {
  it('keeps the old app beside the new one', async () => {
    const { adapter, apps, files, journal } = mac({ [TARGET]: plist('com.recast.app', '0.1.4') });
    expect(await adapter.install(request)).toMatchObject({ version: '0.1.1', location: TARGET });
    expect(apps()).toEqual(['/Applications/Recast 0.1.4.app', TARGET]);
    expect(files.get(`/Applications/Recast 0.1.4.app/${PLIST}`)).toContain('com.recast.app');
    expect(journal).toEqual([]);
  });

  it('does not move it while it is open', async () => {
    const { adapter, files } = mac({ [TARGET]: plist('com.recast.app', '0.1.4') }, [TARGET]);
    await expect(adapter.install(request)).rejects.toMatchObject({ code: 'app-running' });
    expect(files.get(`${TARGET}/${PLIST}`)).toContain('com.recast.app');
  });

  it('keeps it when the install needs administrator rights too', () => {
    const script = (keepBackup: boolean) => elevatedSwapScript({
      artifactPath: '/tmp/r.zip', artifactKind: 'mac-zip', sha512: artifact.sha512, targetPath: TARGET, backupPath: '/Applications/Recast 0.1.4.app',
      keepBackup, bundleName: 'Recast.app', bundleId: recast.bundleId, verification: { trust: 'unverified', signer: null, message: '' },
    });
    expect(script(true)).not.toContain("rm -rf '/Applications/Recast 0.1.4.app'");
    expect(script(false)).toContain("rm -rf '/Applications/Recast 0.1.4.app'");
  });
});

it('still replaces its own older version without leaving a copy', async () => {
  const { adapter, apps } = mac({ [TARGET]: plist('com.lumacast.recast', '0.1.0') });
  await adapter.install(request);
  expect(apps()).toEqual([TARGET]);
});

it('uninstalls an app that is already gone', async () => {
  const { adapter } = mac({});
  const gone = { app: 'recast' as const, version: '0.1.1', location: TARGET, scope: 'system' as const };
  await expect(adapter.uninstall({ app: recast, installed: gone, removeUserData: false })).resolves.toBeUndefined();
  await expect(adapter.uninstall({ app: recast, installed: null, removeUserData: false })).resolves.toBeUndefined();
});
