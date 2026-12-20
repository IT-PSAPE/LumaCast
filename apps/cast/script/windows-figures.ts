import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/** Build the Node-API sampler only on Windows and ship it alongside the main entry. */
export function windowsFiguresPlugin(appDir: string): Plugin {
  let binary: Buffer | undefined;
  const cwd = path.join(appDir, 'native/windows-figures');
  const inputs = ['windows-figures.cc', 'binding.gyp'].map(name => path.join(cwd, name));
  return {
    name: 'cast-windows-figures',
    watchChange(id) {
      if (inputs.includes(path.normalize(id))) binary = undefined;
    },
    buildStart() {
      if (process.platform !== 'win32') return;
      for (const input of inputs) this.addWatchFile(input);
      const fileName = 'windows_figures.node';
      if (!binary) {
        const resolve = createRequire(path.join(appDir, 'package.json')).resolve;
        const gyp = resolve('node-gyp/bin/node-gyp.js');
        const env = { ...process.env };
        delete env.LUMASTREAM_GOOGLE_CLIENT_SECRET;
        const options = { cwd, env, stdio: 'inherit' as const, windowsHide: true };
        execFileSync(process.execPath, [gyp, 'rebuild'], options);
        if (env.GITHUB_ACTIONS === 'true') execFileSync(process.execPath, ['check.cjs'], options);
        binary = readFileSync(path.join(cwd, 'build/Release', fileName));
      }
      this.emitFile({ type: 'asset', fileName, source: binary });
    },
  };
}
