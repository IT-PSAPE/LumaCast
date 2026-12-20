import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { developmentElectron } from '../../../tool/zoom-development.mjs';

const appDir = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const mode = process.argv[2] ?? 'dev';
if (!['dev', 'preview'].includes(mode)) throw new Error('Usage: node script/dev.mjs [dev|preview]');

// Electron 42+ prepares its binary on require; electron-vite 3 only reads path.txt.
const electronPath = developmentElectron(require('electron'));
const vitePackage = require.resolve('electron-vite/package.json');
const environment = { ...process.env, ELECTRON_EXEC_PATH: electronPath };
delete environment.ELECTRON_RUN_AS_NODE;
// Keep OAuth credentials in the local process, out of Vite's build defines.
const { LUMASTREAM_GOOGLE_CLIENT_SECRET } = require('vite').loadEnv('development', path.resolve(appDir, '../..'), 'LUMASTREAM_GOOGLE_CLIENT_SECRET');
if (LUMASTREAM_GOOGLE_CLIENT_SECRET) environment.LUMASTREAM_GOOGLE_CLIENT_SECRET = LUMASTREAM_GOOGLE_CLIENT_SECRET;
// Anything after the mode is forwarded to Electron (e.g. --user-data-dir, --remote-debugging-port).
const appArgs = process.argv.slice(3);
const child = spawn(process.execPath, [path.join(path.dirname(vitePackage), 'bin/electron-vite.js'), mode, ...(appArgs.length ? ['--', ...appArgs] : [])], {
  cwd: appDir, stdio: 'inherit', env: environment,
});
child.on('error', (error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
