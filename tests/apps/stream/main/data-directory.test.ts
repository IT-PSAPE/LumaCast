import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDataDirectory } from '../../../../apps/stream/main/data-directory';

const appData = path.join(path.sep, 'appdata');

describe('resolveDataDirectory', () => {
  it('defaults to <appData>/LumaStream', () => {
    expect(resolveDataDirectory({ appData, env: {}, argv: ['electron', '.'] })).toBe(path.join(appData, 'LumaStream'));
  });
  it('honours Electron\'s --user-data-dir switch', () => {
    expect(resolveDataDirectory({ appData, env: {}, argv: ['electron', '.', '--user-data-dir=/tmp/stream-test'] })).toBe(path.resolve('/tmp/stream-test'));
  });
  it('lets LUMASTREAM_DATA_DIR win over the switch', () => {
    expect(resolveDataDirectory({ appData, env: { LUMASTREAM_DATA_DIR: '/tmp/env-dir' }, argv: ['--user-data-dir=/tmp/flag'] })).toBe(path.resolve('/tmp/env-dir'));
  });
  it('ignores empty values', () => {
    expect(resolveDataDirectory({ appData, env: { LUMASTREAM_DATA_DIR: '  ' }, argv: ['--user-data-dir='] })).toBe(path.join(appData, 'LumaStream'));
  });
});
