import { cp, mkdir, rm, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The stream-host package directory: native/, vendor/ and script/ live here.
const hostDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nativeDir = path.join(hostDirectory, 'native', 'zoom');
const stageRoot = path.join(nativeDir, 'stage');
// node-gyp and electron are the app's tooling (the app declares them): resolve them from the app that runs this script.
const require = createRequire(path.join(process.cwd(), 'package.json'));
const sdkRoot = process.env.ZOOM_MEETING_SDK_ROOT ? path.resolve(process.env.ZOOM_MEETING_SDK_ROOT) : '';
const platform = process.platform;
const sdkPackageRoot = path.dirname(sdkRoot);
const driver = path.join(sdkPackageRoot, 'Plugins', 'ZoomAudioDevice.driver');

if (platform !== 'win32' && platform !== 'darwin') throw new Error('Zoom Meeting SDK packages are available for Windows and macOS only.');
if (!sdkRoot) throw new Error('Set ZOOM_MEETING_SDK_ROOT to the extracted Zoom Meeting SDK directory before building the native sender.');
const requiredInputs = platform === 'win32'
  ? [path.join(sdkRoot, 'h'), path.join(sdkRoot, 'lib', 'sdk.lib'), path.join(sdkRoot, 'bin')]
  : [path.join(sdkRoot, 'ZoomSDK.framework'), path.join(sdkRoot, 'protobuf.framework'), driver];
requiredInputs.push(path.join(sdkPackageRoot, 'OSS-LICENSE.pdf'));
for (const input of requiredInputs) {
  try { await stat(input); }
  catch { throw new Error(`The Zoom SDK directory is incomplete: missing ${input}`); }
}

const electronVersion = require('electron/package.json').version;
const nodeGypCli = require.resolve('node-gyp/bin/node-gyp.js');
const build = spawnSync(process.execPath, [nodeGypCli, 'rebuild', '--directory', nativeDir, `--target=${electronVersion}`, '--dist-url=https://electronjs.org/headers'], {
  cwd: hostDirectory,
  stdio: 'inherit',
  windowsHide: true,
  env: { ...process.env, ZOOM_MEETING_SDK_ROOT: sdkRoot },
});
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);

const addon = path.join(nativeDir, 'build', 'Release', 'lumastream-zoom-sdk.node');
await stat(addon);
const stageDirectory = path.join(stageRoot, platform === 'win32' ? 'windows' : 'macos');
const licenseDirectory = path.join(stageRoot, 'third-party');
await rm(stageDirectory, { recursive: true, force: true });
await rm(licenseDirectory, { recursive: true, force: true });
await mkdir(stageDirectory, { recursive: true });
await mkdir(licenseDirectory, { recursive: true });

if (platform === 'win32') {
  await cp(path.join(sdkRoot, 'bin'), path.join(stageDirectory, 'bin'), { recursive: true });
} else {
  // SDK authentication looks for companion libraries in the app’s Contents/Frameworks.
  // Preserve framework symlinks, but don't distribute the build-time SDK headers.
  const copyOptions = { recursive: true, dereference: false, verbatimSymlinks: true };
  const frameworks = path.join(stageRoot, 'Frameworks');
  await rm(frameworks, { recursive: true, force: true });
  await cp(sdkRoot, frameworks, {
    ...copyOptions,
    filter: (source) => !['Headers', 'PrivateHeaders', 'Modules'].includes(path.basename(source)),
  });
  const plugins = path.join(stageRoot, 'PlugIns');
  await rm(plugins, { recursive: true, force: true });
  await cp(driver, path.join(plugins, 'ZoomAudioDevice.driver'), copyOptions);
}
await cp(addon, path.join(stageDirectory, path.basename(addon)));
await cp(path.join(sdkPackageRoot, 'OSS-LICENSE.pdf'), path.join(licenseDirectory, 'OSS-LICENSE.pdf'));
for (const name of ['README.md', 'CHANGELOG.md', 'version.txt']) {
  try { await cp(path.join(sdkPackageRoot, name), path.join(licenseDirectory, name)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
process.stdout.write(`Prepared Zoom Meeting SDK ${platform} runtime for Electron ${electronVersion}.\n`);
