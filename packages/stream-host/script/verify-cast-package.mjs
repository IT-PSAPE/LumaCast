import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { mediaEngineExecutableName } from './media-engine-platform.mjs';
import { fileMatchesSha256 } from './media-engine-staging.mjs';

async function requireFile(filename) {
  let info;
  try { info = await stat(filename); } catch { /* Report the packaged path below. */ }
  if (!info?.isFile() || !info.size) throw new Error(`Cast package is missing a nonempty ${filename}.`);
}

async function containsDll(directory) {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch { return false; }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.dll')) {
      await requireFile(path.join(directory, entry.name));
      return true;
    }
    if (entry.isDirectory() && await containsDll(path.join(directory, entry.name))) return true;
  }
  return false;
}

/** Run after extraResources are copied and before signing or creating installers. */
export async function verifyCastPackage(resources, platform, arch) {
  if (!['win32', 'darwin', 'linux'].includes(platform)) throw new Error(`Unsupported Cast package platform: ${platform}.`);
  const notices = path.join(resources, 'third-party', 'ffmpeg');
  for (const name of ['provenance.json', 'NOTICE.md', 'COPYING.LGPL', 'corresponding-source.tar.gz', 'build-materials.tar.gz']) {
    await requireFile(path.join(notices, name));
  }
  const provenance = JSON.parse(await readFile(path.join(notices, 'provenance.json'), 'utf8'));
  const executable = mediaEngineExecutableName(platform);
  if (provenance.source !== 'explicit' || provenance.platform !== `${platform}-${arch}`
    || !provenance.files || provenance.files[executable] !== provenance.executableSha256) {
    throw new Error('Cast package media-engine provenance does not match the target.');
  }
  for (const [name, digest] of Object.entries(provenance.files)) {
    if (!/^[a-z\d_.-]+$/i.test(name) || (name !== executable && (platform !== 'win32' || !name.toLowerCase().endsWith('.dll')))
      || typeof digest !== 'string' || !await fileMatchesSha256(path.join(resources, 'media-engine', name), digest)) {
      throw new Error(`Cast package media-engine file failed verification: ${name}.`);
    }
  }
  if (!Object.hasOwn(provenance.files, executable)) throw new Error('Cast package has no media-engine executable.');
  await requireFile(path.join(resources, 'presentation-fonts', 'LICENSES.md'));
  await requireFile(path.join(resources, 'third-party', 'presentation', 'NOTICE.md'));
  await requireFile(path.join(resources, 'third-party', 'noise-suppression', 'NOTICE.md'));
  await requireFile(path.join(resources, 'app.asar.unpacked', 'node_modules', '@lumacast', 'ndi-native', 'build', 'Release', 'ndi_native.node'));

  if (platform !== 'linux') {
    await requireFile(path.join(resources, 'application-audio', platform === 'win32' ? 'AudioLoopback.exe' : 'lumastream-audio-tap'));
    await requireFile(path.join(resources, 'zoom-sdk', 'lumastream-zoom-sdk.node'));
    await requireFile(path.join(resources, 'third-party', 'zoom', 'OSS-LICENSE.pdf'));
    if (platform === 'win32') {
      if (!await containsDll(path.join(resources, 'zoom-sdk', 'bin'))) throw new Error('Cast package is missing the Windows Zoom SDK DLLs.');
    } else {
      await requireFile(path.join(resources, 'zoom-sdk', 'ZoomSDK.framework', 'Versions', 'A', 'ZoomSDK'));
      await requireFile(path.join(resources, 'zoom-sdk', 'protobuf.framework', 'Versions', 'A', 'protobuf'));
    }
  }
}

export default async function afterPack(context) {
  await verifyCastPackage(context.packager.getResourcesDir(context.appOutDir), context.electronPlatformName,
    // electron-builder's Arch enum uses 1 for x64 and 3 for arm64.
    ({ 1: 'x64', 3: 'arm64' })[context.arch] ?? String(context.arch));
}
