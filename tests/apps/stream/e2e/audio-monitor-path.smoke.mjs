import { resolveAppElectron } from '../../../../tool/app-electron.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
const repositoryRoot = process.cwd();
const playwrightRequire = createRequire(path.resolve('package.json'));
const { _electron: electron } = playwrightRequire('@playwright/test');
const { binaryPath: electronBinary, version: electronVersion } = resolveAppElectron('stream');
const runRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lumastream-audio-monitor-'));
const dataDirectory = path.join(runRoot, 'electron-data');
const bootstrapPath = path.join(runRoot, 'bootstrap.cjs');

function audioWasmInlinePlugin() {
  return {
    name: 'stream-audio-monitor-inline-wasm',
    enforce: 'pre',
    load(id) {
      const [filePath, query = ''] = id.split('?', 2);
      if (!filePath.endsWith('.wasm') || !query.split('&').includes('inline')) return null;
      const bytes = fsSync.readFileSync(filePath);
      return `export default ${JSON.stringify(`data:application/wasm;base64,${bytes.toString('base64')}`)};`;
    },
  };
}

const fsSync = await import('node:fs');
const vite = await createServer({
  configFile: false,
  root: repositoryRoot,
  logLevel: 'error',
  plugins: [audioWasmInlinePlugin()],
  resolve: {
    alias: {
      '@lumacast/stream-model': path.join(repositoryRoot, 'packages/stream-model/src/index.ts'),
      '@lumacast/stream-studio': path.join(repositoryRoot, 'packages/stream-studio/src/index.ts'),
    },
  },
  optimizeDeps: { entries: ['tests/apps/stream/e2e/audio-monitor-path.fixture.html'] },
  server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repositoryRoot, runRoot] } },
});
let app;
let failure;
try {
  await vite.listen();
  const viteAddress = vite.httpServer.address();
  assert(viteAddress && typeof viteAddress !== 'string', 'Vite did not open a local fixture server.');
  const fixtureUrl = `http://127.0.0.1:${viteAddress.port}/tests/apps/stream/e2e/audio-monitor-path.fixture.html`;
  await fs.writeFile(bootstrapPath, `
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const dataDirectory = ${JSON.stringify(dataDirectory)};
app.setPath('appData', dataDirectory);
app.setPath('userData', path.join(dataDirectory, 'user-data'));
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.whenReady().then(() => {
  app.dock?.hide();
  const window = new BrowserWindow({ show: false, width: 640, height: 360, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  window.webContents.setBackgroundThrottling(false);
  void window.loadURL(${JSON.stringify(fixtureUrl)});
});
app.on('window-all-closed', () => app.quit());
`, 'utf8');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const args = [
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    '--disable-gpu',
    bootstrapPath,
  ];
  console.log(`Launching isolated Stream audio fixture with Electron ${electronVersion}.`);
  app = await electron.launch({ executablePath: electronBinary, args, env, timeout: 60_000 });
  const page = await app.firstWindow();
  page.on('console', (message) => { if (message.type() === 'error') console.error(`[renderer] ${message.text()}`); });
  page.on('pageerror', (error) => console.error(`[renderer:error] ${error.message}`));
  await page.waitForFunction(() => window.__streamAudioMonitorProof?.status === 'passed' || window.__streamAudioMonitorProof?.status === 'failed', null, { timeout: 30_000 });
  const proof = await page.evaluate(() => window.__streamAudioMonitorProof);
  assert.equal(proof?.status, 'passed', `Audio monitor fixture failed: ${proof?.error ?? 'no diagnostic returned'}`);
  console.log(JSON.stringify(proof?.result, null, 2));
} catch (error) {
  failure = error;
} finally {
  if (app) {
    const processHandle = app.process();
    processHandle.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5_000);
      processHandle.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    if (processHandle.exitCode === null && processHandle.signalCode === null) processHandle.kill('SIGKILL');
  }
  await vite.close();
  await fs.rm(runRoot, { recursive: true, force: true });
}

if (failure) throw failure;
