import path from 'node:path';
import { expect, it } from 'vitest';
import { affectedAppsFor, buildDependencyGraph } from '../../tool/ci/affected-apps.mjs';
import { parseArgs, planForSelection } from '../../tool/ci/run.mjs';
import { checkCiResults } from '../../tool/ci/check-results.mjs';
import { profileLaunchConfig } from '../../tool/ci/launch-smoke.mjs';
import { decideStableRelease } from '../../tool/release-version.mjs';

it('validates both Stream consumers once for shared changes without launching a window', () => {
  const graph = buildDependencyGraph(process.cwd());
  const { apps } = affectedAppsFor(['packages/stream-host/src/recording-store.ts'], graph);
  expect(apps).toEqual(['cast', 'stream']);
  const plan = planForSelection(apps, graph, parseArgs(['--affected', '--only', 'unit']));
  expect(plan).toHaveLength(1);
  expect(plan[0]?.args.slice(0, 2)).toEqual(['vitest', 'run']);
  expect(plan[0]?.args).toEqual(expect.arrayContaining([
    'tests/apps/cast/', 'tests/apps/stream/', 'tests/packages/stream-host/', 'tests/tool/',
  ]));
  expect(new Set(plan[0]?.args).size).toBe(plan[0]?.args.length);
  expect(affectedAppsFor(['docs/ARCHITECTURE.md'], graph).apps).toEqual([]);
});

it('isolates startup checks even with an inherited Stream profile override', () => {
  const profile = profileLaunchConfig('/scratch');
  const env = { LUMASTREAM_DATA_DIR: '/real-project', ...profile.env };
  expect(env.LUMASTREAM_DATA_DIR).toBe('/scratch');
  expect(profile.env.LUMACAST_DOCUMENTS_DIR).toBe(path.join('/scratch', 'Documents'));
  expect(profile.args).toContain('--user-data-dir=/scratch');
});

it('requires results for every selected app even when other jobs pass', () => {
  const jobs = {
    detect: { result: 'success', outputs: { apps: '["cast"]' } },
    stream: { result: 'skipped' },
  };
  expect(() => checkCiResults(jobs)).toThrow(/cast/);
  expect(() => checkCiResults({ ...jobs, cast: { result: 'skipped' } })).toThrow(/cast/);
  expect(checkCiResults({ ...jobs, cast: { result: 'success' } })).toEqual(['cast']);
});

it('requires every selected installer matrix to pass during a packaging check', () => {
  const packaged = { result: 'success', outputs: { package_result: 'success' } };
  const jobs = {
    detect: { result: 'success', outputs: { apps: '["cast","cloud"]' } },
    cast: packaged,
    cloud: packaged,
  };
  expect(checkCiResults(jobs, true)).toEqual(['cast', 'cloud']);
  for (const app of ['cast', 'cloud']) {
    for (const result of ['skipped', 'failure', 'cancelled', undefined]) {
      const incomplete = { ...jobs, [app]: { result: 'success', outputs: { package_result: result } } };
      expect(() => checkCiResults(incomplete, true)).toThrow(`Installer checks for '${app}'`);
      expect(checkCiResults(incomplete)).toEqual(['cast', 'cloud']);
    }
  }
});

it('allows a new stable version once and blocks older releases from replacing it', () => {
  const push = {
    app: 'cast', eventName: 'push', tagExists: false, previousVersionSource: 'app-manifest',
    previousVersion: '1.9.0', currentVersion: '1.10.0', highestPublishedVersion: '1.9.0',
  };
  expect(decideStableRelease(push).shouldRelease).toBe(true);
  expect(decideStableRelease({ ...push, eventName: 'workflow_dispatch' }).shouldRelease).toBe(false);
  expect(decideStableRelease({ ...push, highestPublishedVersion: '1.10.0' }).shouldRelease).toBe(false);
  expect(() => decideStableRelease({ ...push, highestPublishedVersion: '1.11.0' })).toThrow(/highest published/);
});
