import { expect, it } from 'vitest';
import path from 'node:path';
import { resolveDataDirectory } from '../../../apps/stream/main/data-directory';

it('prefers the isolated environment directory, then the Electron flag, then app data', () => {
  const options = { appData: '/app-data', argv: ['electron', '--user-data-dir=/flag'], env: { LUMASTREAM_DATA_DIR: ' /env ' } };
  expect(resolveDataDirectory(options)).toBe(path.resolve('/env'));
  expect(resolveDataDirectory({ ...options, env: {} })).toBe(path.resolve('/flag'));
  expect(resolveDataDirectory({ ...options, env: {}, argv: [] })).toBe(path.join('/app-data', 'LumaStream'));
});
