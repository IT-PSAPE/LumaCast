import path from 'node:path';

/**
 * Where LumaStream keeps its data. Precedence, highest first:
 * 1. `LUMASTREAM_DATA_DIR` (documented override for isolated runs).
 * 2. Electron's `--user-data-dir=<path>` switch, so tests and reviewers can isolate a run.
 * 3. `<appData>/LumaStream`.
 * The Chromium profile always lives in `<dataDirectory>/user-data`.
 */
export function resolveDataDirectory(options: { appData: string; env: NodeJS.ProcessEnv; argv: readonly string[] }): string {
  const fromEnv = options.env.LUMASTREAM_DATA_DIR?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  const flag = options.argv.find((argument) => argument.startsWith('--user-data-dir='));
  const fromFlag = flag?.slice('--user-data-dir='.length).trim();
  if (fromFlag) return path.resolve(fromFlag);
  return path.join(options.appData, 'LumaStream');
}
