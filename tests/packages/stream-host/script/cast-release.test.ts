import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { castReleaseConfiguration, extractCastReleaseBundle, fetchCastReleaseBundle } from '../../../../packages/stream-host/script/cast-release-bundle.mjs';
import { mediaEngineExecutableName } from '../../../../packages/stream-host/script/media-engine-platform.mjs';
import { assertPortableLinuxDependencies } from '../../../../packages/stream-host/script/prepare-cast-release.mjs';
import { verifyCastPackage } from '../../../../packages/stream-host/script/verify-cast-package.mjs';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../');
const { ZipFile } = require('yazl') as {
  ZipFile: new () => { outputStream: Readable; addBuffer(data: Buffer, name: string, options?: { mode: number }): void; end(): void };
};
const scratch: string[] = [];
const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const config = {
  CAST_RELEASE_BUNDLE_URL: 'https://example.com/bundle.zip',
  CAST_RELEASE_BUNDLE_SHA256: 'a'.repeat(64),
  LUMASTREAM_GOOGLE_CLIENT_ID: 'google-client-id',
  LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID: 'zoom-client-id',
};

async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-release-test-'));
  scratch.push(directory);
  return directory;
}

async function zipFile(filename: string, entries: { name: string; data: string; mode?: number }[]) {
  const zip = new ZipFile();
  for (const { name, data, mode } of entries) zip.addBuffer(Buffer.from(data), name, { mode: mode ?? 0o100644 });
  const writing = pipeline(zip.outputStream, createWriteStream(filename));
  zip.end();
  await writing;
}

async function writeRelative(root: string, name: string, contents: string) {
  const target = path.join(root, ...name.split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents);
}

async function packageFixture(platform: string, arch: string) {
  const directory = await temporaryDirectory();
  const executable = mediaEngineExecutableName(platform);
  const engine = 'fixture engine';
  const provenance = {
    source: 'explicit', platform: `${platform}-${arch}`, executableSha256: digest(engine),
    files: { [executable]: digest(engine) },
  };
  const files = [
    `media-engine/${executable}`,
    'third-party/ffmpeg/NOTICE.md', 'third-party/ffmpeg/COPYING.LGPL',
    'third-party/ffmpeg/corresponding-source.tar.gz', 'third-party/ffmpeg/build-materials.tar.gz',
    'presentation-fonts/LICENSES.md', 'third-party/presentation/NOTICE.md', 'third-party/noise-suppression/NOTICE.md',
    'app.asar.unpacked/node_modules/@lumacast/ndi-native/build/Release/ndi_native.node',
  ];
  if (platform !== 'linux') {
    files.push('zoom-sdk/lumastream-zoom-sdk.node', 'third-party/zoom/OSS-LICENSE.pdf');
    if (platform === 'win32') files.push('application-audio/AudioLoopback.exe', 'zoom-sdk/bin/sdk.dll');
    else files.push('application-audio/lumastream-audio-tap', 'zoom-sdk/ZoomSDK.framework/Versions/A/ZoomSDK', 'zoom-sdk/protobuf.framework/Versions/A/protobuf');
  }
  for (const name of files) await writeRelative(directory, name, name.startsWith('media-engine/') ? engine : 'fixture');
  await writeRelative(directory, 'third-party/ffmpeg/provenance.json', JSON.stringify(provenance));
  return directory;
}

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Cast release configuration', () => {
  it('requires platform-specific public IDs and an approved SHA-256', () => {
    expect(castReleaseConfiguration(config, 'darwin', 'arm64').sha256).toBe('a'.repeat(64));
    expect(() => castReleaseConfiguration({ ...config, LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID: '' }, 'win32', 'x64')).toThrow('LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID');
    expect(() => castReleaseConfiguration({ ...config, LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID: '' }, 'linux', 'x64')).not.toThrow();
    expect(() => castReleaseConfiguration({ ...config, LUMASTREAM_GOOGLE_CLIENT_ID: '' }, 'linux', 'x64')).toThrow('LUMASTREAM_GOOGLE_CLIENT_ID');
    expect(() => castReleaseConfiguration({ ...config, CAST_RELEASE_BUNDLE_SHA256: 'bad' }, 'linux', 'x64')).toThrow('SHA-256');
    expect(() => castReleaseConfiguration(config, 'win32', 'arm64')).toThrow('not supported');
  });

  it('restricts credentials to GitHub release asset API requests', () => {
    expect(() => castReleaseConfiguration({ ...config, CAST_RELEASE_BUNDLE_TOKEN: 'token' }, 'linux', 'x64')).toThrow('GitHub release asset');
    expect(castReleaseConfiguration({
      ...config, CAST_RELEASE_BUNDLE_URL: 'https://api.github.com/repos/owner/repo/releases/assets/42',
      CAST_RELEASE_BUNDLE_TOKEN: 'token',
    }, 'linux', 'x64').token).toBe('token');
    expect(() => castReleaseConfiguration({ ...config, CAST_RELEASE_BUNDLE_URL: 'http://example.com/a.zip' }, 'linux', 'x64')).toThrow('HTTPS');
    expect(() => castReleaseConfiguration({ ...config, CAST_RELEASE_BUNDLE_PATH: '/local.zip' }, 'linux', 'x64')).toThrow('exactly one');
  });

  it('checks local bundle bytes before extraction', async () => {
    const directory = await temporaryDirectory();
    const source = path.join(directory, 'source.zip');
    await writeFile(source, 'approved bytes');
    const destination = path.join(directory, 'copy.zip');
    await fetchCastReleaseBundle({ localPath: source, sha256: digest('approved bytes') }, destination);
    expect(await readFile(destination, 'utf8')).toBe('approved bytes');
    await expect(fetchCastReleaseBundle({ localPath: source, sha256: '0'.repeat(64) }, path.join(directory, 'bad.zip'))).rejects.toThrow('SHA-256');
  });
});

describe('Cast release bundle extraction', () => {
  it('extracts files and rejects traversal in archive names', async () => {
    const directory = await temporaryDirectory();
    const archive = path.join(directory, 'bundle.zip');
    await zipFile(archive, [{ name: 'ffmpeg/bin/ffmpeg', data: 'engine', mode: 0o100755 }]);
    await extractCastReleaseBundle(archive, path.join(directory, 'good'));
    expect(await readFile(path.join(directory, 'good', 'ffmpeg', 'bin', 'ffmpeg'), 'utf8')).toBe('engine');

    await zipFile(archive, [{ name: 'safe.txt', data: 'unsafe' }]);
    const bytes = await readFile(archive);
    const unsafe = Buffer.from(bytes.toString('latin1').replaceAll('safe.txt', '../a.txt'), 'latin1');
    await writeFile(archive, unsafe);
    await expect(extractCastReleaseBundle(archive, path.join(directory, 'bad'))).rejects.toThrow();
  });

  it.skipIf(process.platform === 'win32')('preserves internal framework links and rejects escaping links', async () => {
    const directory = await temporaryDirectory();
    const archive = path.join(directory, 'bundle.zip');
    await zipFile(archive, [
      { name: 'Framework/Versions/A/SDK', data: 'binary' },
      { name: 'Framework/Versions/Current', data: 'A', mode: 0o120777 },
      { name: 'Framework/SDK', data: 'Versions/Current/SDK', mode: 0o120777 },
    ]);
    await extractCastReleaseBundle(archive, path.join(directory, 'good'));
    expect(await readFile(path.join(directory, 'good', 'Framework', 'SDK'), 'utf8')).toBe('binary');
    await zipFile(archive, [{ name: 'escape', data: '../outside', mode: 0o120777 }]);
    await expect(extractCastReleaseBundle(archive, path.join(directory, 'bad'))).rejects.toThrow('unsafe link');
  });
});

describe('Cast packaged resources', () => {
  it('rejects Linux engine dependencies absent from the base runtime', () => {
    expect(() => assertPortableLinuxDependencies('0x1 (NEEDED) Shared library: [libc.so.6]\n0x2 (NEEDED) Shared library: [libstdc++.so.6]')).not.toThrow();
    expect(() => assertPortableLinuxDependencies('0x1 (NEEDED) Shared library: [librist.so.4]')).toThrow('librist.so.4');
  });

  it.each([['win32', 'x64'], ['darwin', 'arm64'], ['linux', 'x64']])('verifies %s-%s resources and rejects a missing engine', async (platform, arch) => {
    const directory = await packageFixture(platform, arch);
    await expect(verifyCastPackage(directory, platform, arch)).resolves.toBeUndefined();
    await writeRelative(directory, `media-engine/${mediaEngineExecutableName(platform)}`, 'corrupted');
    await expect(verifyCastPackage(directory, platform, arch)).rejects.toThrow('failed verification');
  });

  it('rejects a missing native integration or mismatched target', async () => {
    const directory = await packageFixture('win32', 'x64');
    await expect(verifyCastPackage(directory, 'win32', 'arm64')).rejects.toThrow('provenance');
    await rm(path.join(directory, 'zoom-sdk', 'bin', 'sdk.dll'));
    await expect(verifyCastPackage(directory, 'win32', 'x64')).rejects.toThrow('Zoom SDK DLLs');
  });
});

describe('Cast native release configuration', () => {
  it('adds the Zoom framework directory to compilation and links the frameworks into the addon', async () => {
    const gyp = JSON.parse(await readFile(path.join(repoRoot, 'packages/stream-host/native/zoom/binding.gyp'), 'utf8'));
    const mac = gyp.targets[0].conditions.find(([condition]: [string]) => condition === "OS=='mac'")[1];
    expect(mac.mac_framework_dirs).toContain('<(zoom_sdk_root)');
    expect(mac.libraries).toEqual(expect.arrayContaining(['-framework ZoomSDK', '-framework protobuf']));
    expect(mac.link_settings).toBeUndefined();
  });

  it('links NDI GPU frameworks into the addon itself', async () => {
    const gyp = JSON.parse(await readFile(path.join(repoRoot, 'packages/ndi-native/binding.gyp'), 'utf8'));
    const mac = gyp.targets[0].conditions.find(([condition]: [string]) => condition === "OS=='mac'")[1];
    expect(mac.libraries).toEqual(expect.arrayContaining(['-framework Metal', '-framework IOSurface', '-framework Foundation']));
  });

  it('preserves the approved Windows FFmpeg executable during signing', async () => {
    const yaml = require('js-yaml') as { load(source: string): { win: { signExts: string[] }; mac: { signIgnore: string[] } } };
    const config = yaml.load(await readFile(path.join(repoRoot, 'apps/cast/electron-builder.yml'), 'utf8'));
    expect(config.win.signExts).toContain('!ffmpeg.exe');
    expect(config.mac.signIgnore).toContain('/Contents/Resources/(third-party|presentation-fonts)/');
  });
});
