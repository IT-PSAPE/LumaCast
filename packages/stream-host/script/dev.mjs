import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { developmentElectron } from '../../../tool/zoom-development.mjs';

// The stream-host package directory (native/, vendor/, script/). The app is the directory npm runs this from.
const hostDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = process.cwd();
const require = createRequire(path.join(appDir, 'package.json'));
const mode = process.argv[2] ?? 'dev';
if (!['dev', 'preview'].includes(mode)) throw new Error('Usage: node <stream-host>/script/dev.mjs [dev|preview] (run from the app directory)');
const mediaEngine = spawnSync(process.execPath, [path.join(hostDir, 'script', 'prepare-media-engine.mjs'), '--development'], { cwd: hostDir, stdio: 'inherit', windowsHide: true });
if (mediaEngine.error) throw mediaEngine.error;
if (mediaEngine.status !== 0) process.exit(mediaEngine.status ?? 1);
const applicationAudio = spawnSync(process.execPath, [path.join(hostDir, 'script', 'prepare-application-audio.mjs')], { cwd: hostDir, stdio: 'inherit', windowsHide: true });
if (applicationAudio.error) throw applicationAudio.error;
if (applicationAudio.status !== 0) process.exit(applicationAudio.status ?? 1);
const packagePath = require.resolve('electron-vite/package.json');
const appEnvironment = require('vite').loadEnv('development', path.resolve(appDir, '../..'), '');
const environment = {
  ...process.env,
  LUMASTREAM_STREAM_DEVELOPMENT_ENGINE: '1',
  ...(appEnvironment.ZOOM_MEETING_SDK_ROOT ? { ZOOM_MEETING_SDK_ROOT: appEnvironment.ZOOM_MEETING_SDK_ROOT } : {}),
  ...(appEnvironment.LUMASTREAM_GOOGLE_CLIENT_SECRET ? { LUMASTREAM_GOOGLE_CLIENT_SECRET: appEnvironment.LUMASTREAM_GOOGLE_CLIENT_SECRET } : {}),
  ...(appEnvironment.LUMASTREAM_ZOOM_CLIENT_ID ? { LUMASTREAM_ZOOM_CLIENT_ID: appEnvironment.LUMASTREAM_ZOOM_CLIENT_ID } : {}),
  ...(appEnvironment.LUMASTREAM_ZOOM_CLIENT_SECRET ? { LUMASTREAM_ZOOM_CLIENT_SECRET: appEnvironment.LUMASTREAM_ZOOM_CLIENT_SECRET } : {}),
};
delete environment.ELECTRON_RUN_AS_NODE;
if (environment.ZOOM_MEETING_SDK_ROOT && !existsSync(path.join(hostDir, 'native', 'zoom', 'build', 'Release', 'lumastream-zoom-sdk.node'))) {
  const buildEnvironment = { ...environment };
  delete buildEnvironment.LUMASTREAM_GOOGLE_CLIENT_SECRET;
  delete buildEnvironment.LUMASTREAM_ZOOM_CLIENT_ID;
  delete buildEnvironment.LUMASTREAM_ZOOM_CLIENT_SECRET;
  const zoomNative = spawnSync(process.execPath, [path.join(hostDir, 'script', 'prepare-zoom-native.mjs')], { cwd: appDir, stdio: 'inherit', windowsHide: true, env: buildEnvironment });
  if (zoomNative.error) throw zoomNative.error;
  if (zoomNative.status !== 0) process.exit(zoomNative.status ?? 1);
}
environment.ELECTRON_EXEC_PATH = developmentElectron(require('electron'));
const child = spawn(process.execPath, [path.join(path.dirname(packagePath), 'bin/electron-vite.js'), mode], {
  cwd: appDir,
  stdio: 'inherit',
  env: environment,
});
child.on('error', (error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
child.on('exit', (code) => process.exit(code ?? 1));
