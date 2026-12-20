import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { developmentElectron } from '../../../tool/zoom-development.mjs';
import { withoutZoomResources } from '../../../packages/stream-host/script/builder-config.mjs';
import { verifyCastPackage } from '../../../packages/stream-host/script/verify-cast-package.mjs';

let contents: string;
let resources: string;

beforeEach(async () => {
  contents = await mkdtemp(path.join(os.tmpdir(), 'cast-package-'));
  resources = path.join(contents, 'Resources');
});

afterEach(async () => {
  await rm(contents, { recursive: true, force: true });
});

async function put(filename: string, value = 'fixture') {
  const destination = path.resolve(resources, filename);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, value);
}

async function prepare(platform: 'darwin' | 'win32' | 'linux') {
  const executable = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const arch = platform === 'darwin' ? 'arm64' : 'x64';
  const digest = createHash('sha256').update('fixture').digest('hex');
  await put('third-party/ffmpeg/provenance.json', JSON.stringify({
    source: 'explicit', platform: platform + '-' + arch, executableSha256: digest, files: { [executable]: digest },
  }));
  for (const name of ['NOTICE.md', 'COPYING.LGPL', 'corresponding-source.tar.gz', 'build-materials.tar.gz']) {
    await put('third-party/ffmpeg/' + name);
  }
  await put('media-engine/' + executable);
  await put('presentation-fonts/LICENSES.md');
  await put('third-party/presentation/NOTICE.md');
  await put('third-party/noise-suppression/NOTICE.md');
  await put('app.asar.unpacked/node_modules/@lumacast/ndi-native/build/Release/ndi_native.node');
  if (platform !== 'linux') {
    await put('application-audio/' + (platform === 'win32' ? 'AudioLoopback.exe' : 'lumastream-audio-tap'));
    await put('zoom-sdk/lumastream-zoom-sdk.node');
    await put('third-party/zoom/OSS-LICENSE.pdf');
  }
  return () => verifyCastPackage(resources, platform, arch);
}

it('requires the Zoom framework layout used by macOS SDK authentication and the audio driver', async () => {
  const verify = await prepare('darwin');
  await put('zoom-sdk/ZoomSDK.framework/Versions/A/ZoomSDK');
  await put('zoom-sdk/protobuf.framework/Versions/A/protobuf');
  await expect(verify()).rejects.toThrow('Frameworks');
  for (const name of ['ZoomSDK', 'protobuf', 'ZoomKit', 'Prism']) {
    await put('../Frameworks/' + name + '.framework/' + name);
  }
  await expect(verify()).rejects.toThrow('ZoomAudioDevice.driver');
  await put('../PlugIns/ZoomAudioDevice.driver/Contents/MacOS/ZoomAudioDevice');
  await expect(verify()).resolves.toBeUndefined();
  await put('../Frameworks/Prism.framework/Prism', '');
  await expect(verify()).rejects.toThrow('Prism');
});

it('requires the actual Windows Zoom SDK DLL', async () => {
  const verify = await prepare('win32');
  await expect(verify()).rejects.toThrow('windows_figures.node');
  await put('app.asar.unpacked/out/main/windows_figures.node');
  await put('zoom-sdk/bin/unrelated.dll');
  await expect(verify()).rejects.toThrow('sdk.dll');
  await put('zoom-sdk/bin/sdk.dll');
  await expect(verify()).resolves.toBeUndefined();
});

it('accepts a Linux package without the unsupported native sender', async () => {
  const verify = await prepare('linux');
  await expect(verify()).resolves.toBeUndefined();
});

it('omits Zoom frameworks, plug-ins and resources from a local no-Zoom package', () => {
  const stage = '../../packages/stream-host/native/zoom/stage/';
  const config = { mac: {
    extraFiles: [{ from: stage + 'Frameworks' }, { from: stage + 'PlugIns/ZoomAudioDevice.driver' }, { from: 'other' }],
    extraResources: [{ from: stage + 'macos' }, { from: 'fonts' }],
  } };
  expect(withoutZoomResources(config).mac).toEqual({
    extraFiles: [{ from: 'other' }], extraResources: [{ from: 'fonts' }],
  });
  expect(config.mac.extraFiles).toHaveLength(3);
});

it('leaves development Electron untouched until Zoom has been prepared', () => {
  const executable = path.join(contents, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  expect(developmentElectron(executable, path.join(contents, 'stage'))).toBe(executable);
});

it.runIf(process.platform === 'darwin')('gives development Electron its own SDK helpers without changing the installation', async () => {
  const executable = path.join(resources, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  await put('Electron.app/Contents/MacOS/Electron');
  await put('Electron.app/Contents/Frameworks/Existing');
  await put('stage/macos/lumastream-zoom-sdk.node');
  await put('stage/Frameworks/ZoomSDK.framework/ZoomSDK');
  await put('stage/PlugIns/ZoomAudioDevice.driver/Contents/MacOS/ZoomAudioDevice');
  const copy = developmentElectron(executable, path.join(resources, 'stage'));
  expect(copy).not.toBe(executable);
  for (const item of ['Frameworks/ZoomSDK.framework/ZoomSDK', 'PlugIns/ZoomAudioDevice.driver/Contents/MacOS/ZoomAudioDevice']) {
    await expect(readFile(path.resolve(copy, '../..', item), 'utf8')).resolves.toBe('fixture');
    await expect(readFile(path.resolve(executable, '../..', item))).rejects.toMatchObject({ code: 'ENOENT' });
  }
});
