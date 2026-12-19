import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const DATA_DIR_ENV = 'LUMASOUNDBOARD_DATA_DIR';

export interface DataDirectoryOptions {
  /** `app.getPath('appData')`. */
  appData: string;
  /** `LUMASOUNDBOARD_DATA_DIR`. */
  envOverride?: string | undefined;
  /** Value of Chromium's `--user-data-dir` switch (empty when absent). */
  switchOverride?: string | undefined;
}

/**
 * The library directory. `LUMASOUNDBOARD_DATA_DIR` wins, then the standard `--user-data-dir`
 * switch, so a second isolated profile (tests, a demo library) never touches the real one.
 */
export function resolveDataDirectory(options: DataDirectoryOptions): string {
  const override = options.envOverride || options.switchOverride;
  return override ? path.resolve(override) : path.join(options.appData, 'LumaSoundboard');
}

/** Electron requires the userData directory to exist before app.setPath(). */
export function prepareUserDataDirectory(directory: string, setPath: (name: 'userData', value: string) => void): void {
  mkdirSync(directory, { recursive: true });
  setPath('userData', directory);
}
