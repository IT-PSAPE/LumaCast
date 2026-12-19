import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') throw new Error('The IOSurface/Metal test requires macOS');

const root = fileURLToPath(new URL('../../../', import.meta.url));
const directory = mkdtempSync(join(tmpdir(), 'lumacast-gpu-'));
const executable = join(directory, 'gpu-texture-test');

try {
  const commands = [
    ['clang++', [
      '-std=c++17',
      join(root, 'tests/packages/ndi-native/gpu-transfer.mm'),
      join(root, 'packages/ndi-native/src/gpu-texture-mac.mm'),
      '-framework', 'Foundation', '-framework', 'IOSurface', '-framework', 'Metal',
      '-o', executable,
    ]],
    [executable, []],
  ];
  for (const [index, [command, args]] of commands.entries()) {
    const result = spawnSync(command, args, {
      stdio: 'inherit',
      timeout: index === 0 ? 90_000 : 40_000,
      killSignal: 'SIGKILL',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
