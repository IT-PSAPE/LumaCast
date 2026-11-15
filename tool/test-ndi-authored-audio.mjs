import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mockRuntime = join(root, 'tests/packages/ndi-native/fixtures/libndi_mock.dylib');
const castMain = join(root, 'apps/cast/out/main/index.js');
const playwrightCli = join(root, 'node_modules/.bin/playwright');

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw Object.assign(new Error(`${command} exited with status ${result.status}`), {
      exitCode: result.status ?? 1,
    });
  }
}

async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('could not reserve an E2E port');
  const { port } = address;
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

if (process.platform !== 'darwin') {
  console.error('The built-Electron NDI audio test requires macOS and the macOS mock runtime.');
  process.exit(1);
}

if (!existsSync(castMain)) {
  console.error('Cast is not built. Build it once with `npm run build:cast`, then rerun this test.');
  process.exit(1);
}

try {
  // Deliberately build only the mock NDI shared library. The test launches the
  // existing Cast Electron build so a caller can verify exactly that artifact.
  run('npm', ['--prefix', 'packages/ndi-native', 'run', 'build:mock-ndi']);
  if (!existsSync(mockRuntime)) throw new Error(`mock NDI runtime was not produced: ${mockRuntime}`);

  const output = mkdtempSync(join(os.tmpdir(), 'lumacast-ndi-authored-audio-results-'));
  const env = {
    ...process.env,
    CAST_NDI_RUNTIME_PATH: mockRuntime,
    E2E_PORT: String(await getFreePort()),
    NDI_AUTHORED_AUDIO_MOCK: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_BINARY;
  delete env.E2E_BASE_URL;
  console.log(`Playwright output: ${output}`);
  run(process.execPath, [
    playwrightCli,
    'test',
    'tests/apps/cast/e2e/authored-video-continuity.spec.ts',
    `--output=${output}`,
  ], env);
} catch (error) {
  console.error(error);
  process.exitCode = error.exitCode ?? 1;
}
