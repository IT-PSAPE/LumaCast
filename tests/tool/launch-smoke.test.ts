// @vitest-environment node
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { parseLaunchArgs, profileLaunchConfig } from '../../tool/ci/launch-smoke.mjs';

describe('launch smoke configuration', () => {
  it('requires an app and validates numeric options', () => {
    expect(() => parseLaunchArgs([])).toThrow('Pass --app');
    expect(() => parseLaunchArgs(['--app', 'cast', '--timeout', 'soon'])).toThrow('--timeout');
    expect(() => parseLaunchArgs(['--app', 'cast', '--bogus'])).toThrow('Unknown argument');
    expect(parseLaunchArgs(['--app', 'cast', '--timeout', '5000', '--settle', '0'])).toEqual({ app: 'cast', timeoutMs: 5000, settleMs: 0 });
  });

  it('confines every profile channel to the scratch directory', () => {
    const profile = '/tmp/profile';
    const linux = profileLaunchConfig(profile, { platform: 'linux', noSandbox: true });
    expect(linux.args).toEqual([`--user-data-dir=${profile}`, '--no-sandbox']);
    expect(linux.env).toMatchObject({ HOME: profile, XDG_CONFIG_HOME: path.join(profile, 'config') });
    const windows = profileLaunchConfig(profile, { platform: 'win32' });
    expect(windows.args).toEqual([`--user-data-dir=${profile}`]);
    expect(windows.env.APPDATA).toBe(path.join(profile, 'appdata'));
  });
});
