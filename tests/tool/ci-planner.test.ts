// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { DependencyGraph } from '../../tool/ci/affected-apps.mjs';
import { parseArgs, planFor, planForSelection } from '../../tool/ci/run.mjs';

const apps = ['cast', 'stream'];
const graph: DependencyGraph = {
  apps,
  packages: ['cast-only', 'shared', 'stream-only'],
  appPackages: new Map([
    ['cast', new Set(['cast-only', 'shared'])],
    ['stream', new Set(['shared', 'stream-only'])],
  ]),
  packageEdges: new Map(),
  dependents: new Map(),
};

describe('local CI planning', () => {
  it('runs the union of unit targets once and keeps app-specific checks', () => {
    const options = parseArgs(['--only', 'typecheck,unit,native,build']);
    const plan = planForSelection(apps, graph, options);
    const units = plan.filter((entry) => entry.step === 'unit');
    expect(units).toHaveLength(1);
    expect(units[0].args).toEqual([
      'vitest', 'run', 'tests/apps/cast/', 'tests/packages/cast-only/',
      'tests/packages/shared/', 'tests/tool/', 'tests/benchmarks/',
      'tests/apps/stream/', 'tests/packages/stream-only/',
    ]);
    expect(plan.filter((entry) => entry.step !== 'unit')).toEqual(
      apps.flatMap((app) => planFor(app, graph, options)).filter((entry) => entry.step !== 'unit'),
    );
    expect(plan.filter((entry) => entry.step === 'build')).toHaveLength(2);
    expect(plan.filter((entry) => entry.step === 'native')).toHaveLength(3);
  });

  it('keeps single-app plans unchanged and handles empty selections', () => {
    const options = parseArgs(['--only', 'unit']);
    expect(planForSelection(['cast'], graph, options)).toEqual(planFor('cast', graph, options));
    expect(planForSelection([], graph, options)).toEqual([]);
  });

  it('honors skip and only for the combined unit step', () => {
    const skipped = planForSelection(apps, graph, parseArgs(['--only', 'unit,build', '--skip', 'unit']));
    expect(skipped.map((entry) => entry.step)).toEqual(['build', 'build']);
    const buildOnly = planForSelection(apps, graph, parseArgs(['--only', 'build']));
    expect(buildOnly.map((entry) => entry.step)).toEqual(['build', 'build']);
  });

  it('runs coverage once in place of scoped units and respects coverage skip', () => {
    for (const args of [['--coverage'], ['--only', 'coverage']]) {
      const plan = planForSelection(apps, graph, parseArgs(args));
      expect(plan.filter((entry) => entry.step === 'coverage')).toHaveLength(1);
      expect(plan.some((entry) => entry.step === 'unit')).toBe(false);
    }
    const plan = planForSelection(apps, graph, parseArgs(['--coverage', '--skip', 'coverage', '--only', 'unit']));
    expect(plan.map((entry) => entry.step)).toEqual(['unit']);
  });

  it('parses dry-run without altering the selected plan', () => {
    const options = parseArgs(['--only', 'unit', '--dry-run']);
    expect(options.dryRun).toBe(true);
    expect(planForSelection(apps, graph, options)).toEqual(
      planForSelection(apps, graph, parseArgs(['--only', 'unit'])),
    );
  });
});
