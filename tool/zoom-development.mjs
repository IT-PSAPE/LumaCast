import { constants, cpSync, existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const stagedRuntime = fileURLToPath(new URL('../packages/stream-host/native/zoom/stage/', import.meta.url));

/** Zoom looks inside the running .app for its helpers even after the addon loads. */
export function developmentElectron(executable, stage = stagedRuntime) {
  if (process.platform !== 'darwin' || !existsSync(path.join(stage, 'macos', 'lumastream-zoom-sdk.node'))) return executable;

  // Keep the installed Electron bundle untouched, including for concurrent dev sessions.
  const app = path.resolve(executable, '../../..');
  if (!app.endsWith('.app')) throw new Error('Expected a macOS Electron application bundle.');
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'lumacast-zoom-dev-'));
  process.once('exit', () => rmSync(scratch, { recursive: true, force: true }));
  const copy = path.join(scratch, path.basename(app));
  cpSync(app, copy, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  const contents = path.join(copy, 'Contents');
  const frameworks = path.join(stage, 'Frameworks');
  for (const entry of readdirSync(frameworks)) {
    symlinkSync(path.join(frameworks, entry), path.join(contents, 'Frameworks', entry));
  }
  symlinkSync(path.join(stage, 'PlugIns'), path.join(contents, 'PlugIns'));
  return path.join(contents, 'MacOS', path.basename(executable));
}
