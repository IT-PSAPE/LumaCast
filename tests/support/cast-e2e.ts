import { createRequire } from 'node:module';
import path from 'node:path';
import { _electron, type ElectronApplication } from '@playwright/test';

const APP_ENTRY = path.resolve('apps/cast');
const requireFromCast = createRequire(path.join(APP_ENTRY, 'package.json'));

/** Launches the built Cast app on a throwaway profile. `args` go before the app entry, e.g. Chromium switches. */
export function launchCast(userDataDir: string, options: { args?: string[]; env?: Record<string, string> } = {}): Promise<ElectronApplication> {
  return _electron.launch({
    executablePath: process.env.ELECTRON_BINARY ?? (requireFromCast('electron') as unknown as string),
    args: [...(options.args ?? []), APP_ENTRY, `--user-data-dir=${userDataDir}`],
    ...(options.env ? { env: options.env } : {}),
  });
}
