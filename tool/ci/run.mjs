#!/usr/bin/env node

// The per-app validation pipeline, runnable identically on a laptop and in
// GitHub Actions. `.github/workflows/ci-release.yml` calls this script for the
// one app it validates; locally it runs any selection of apps, or exactly the
// apps the gate would pick for the current diff. Keeping every step here means
// there is one definition of "CI passes" and it can be reproduced before a push.
//
//   node tool/ci/run.mjs --app cast                 one app
//   node tool/ci/run.mjs --app cast --app cloud     several apps
//   node tool/ci/run.mjs --all                      every app
//   node tool/ci/run.mjs --affected [--base <ref>]  what the gate would run
//                                                   (default base: origin/main)
//   node tool/ci/run.mjs --list-steps
//   node tool/ci/run.mjs --app cast --app stream --dry-run
//
// Options: --coverage replaces every app's scoped unit step with one whole-suite
// Vitest run under v8 coverage (`npm run test:coverage`): per-area thresholds are
// only meaningful over the whole suite, so coverage is never scoped to an app;
// --e2e runs the steps that need a display (xvfb-run on Linux): the
// Electron launch smoke for every app and each app's end-to-end suite (Cast:
// Playwright Chromium against the built renderer; Flux: `npm run e2e`; any other
// app that declares an `e2e:ci` script, today Stream and Chord);
// --skip <steps> and --only <steps> take comma-separated step names;
// --dry-run prints the selected commands without executing them;
// --head <ref> pairs with --affected.
//
// Steps, in order. Shared steps and the union of unit targets run once per
// invocation. App-specific steps run once per app:
//   deps          ensure native packages (shared)
//   runtime       provision and verify the app's pinned Electron
//   typecheck     root tsc plus the app workspace tsconfig
//   lint          ESLint over the whole repository, zero warnings (shared)
//   architecture  boundary check, the checker's own fixtures, ADR index, repo-root
//                 and tsconfig-path guards (shared)
//   unit          Vitest, scoped to the selected apps' tests, their packages'
//                 tests, and the shared tool tests (skipped under --coverage)
//   coverage      with --coverage (or --only coverage): the whole suite under v8
//                 coverage, per-area and repo-wide thresholds, summary in coverage/
//                 (shared, runs once)
//   native        Cast only: the NDI native addon and frame-transport tests
//   build         electron-vite build for the app
//   launch        with --e2e, every app: launch the built Electron app with a
//                 throwaway profile and assert a first window paints with no
//                 renderer crash (tool/ci/launch-smoke.mjs)
//   e2e           with --e2e: Cast (Playwright against the built renderer),
//                 Flux (`npm run e2e`), and apps with an `e2e:ci` script

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildDependencyGraph, decideApps, testPathsFor } from './affected-apps.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STEPS = ['deps', 'runtime', 'typecheck', 'lint', 'architecture', 'coverage', 'unit', 'native', 'build', 'launch', 'e2e'];
const SHARED_STEPS = new Set(['deps', 'lint', 'architecture', 'coverage']);
const IS_WINDOWS = process.platform === 'win32';
const IN_ACTIONS = process.env.GITHUB_ACTIONS === 'true';

// How an app's end-to-end suite is invoked, or null when it has none. Cast and
// Flux predate the `e2e:ci` convention; every other app opts in by declaring an
// `e2e:ci` script in its own package.json, so adding one needs no change here.
function e2eCommandFor(app, rootDir = ROOT) {
  if (app === 'cast') return { executable: 'npx', args: ['playwright', 'test'], env: { DEBUG: 'pw:browser' } };
  if (app === 'flux') {
    return {
      executable: 'npm',
      args: ['run', 'e2e', '--workspace', 'apps/flux'],
      env: IN_ACTIONS && process.platform === 'linux' ? { LUMAFLUX_E2E_NO_SANDBOX: '1' } : {},
    };
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'apps', app, 'package.json'), 'utf8'));
    if (manifest.scripts?.['e2e:ci']) return { executable: 'npm', args: ['run', 'e2e:ci', '--workspace', `apps/${app}`], env: {} };
  } catch {
    // No manifest: no suite.
  }
  return null;
}

function parseArgs(argv) {
  const options = { apps: [], all: false, affected: false, e2e: false, coverage: false, dryRun: false, skip: new Set(), only: null, head: 'HEAD' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} expects a value.`);
      return argv[index];
    };
    const steps = (value) => value.split(',').map((step) => step.trim()).filter(Boolean);
    if (arg === '--app') options.apps.push(...next().split(',').map((app) => app.trim()).filter(Boolean));
    else if (arg === '--all') options.all = true;
    else if (arg === '--affected') options.affected = true;
    else if (arg === '--base') options.base = next();
    else if (arg === '--head') options.head = next();
    else if (arg === '--e2e') options.e2e = true;
    else if (arg === '--coverage') options.coverage = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--skip') for (const step of steps(next())) options.skip.add(step);
    else if (arg === '--only') options.only = new Set(steps(next()));
    else if (arg === '--list-steps') options.listSteps = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown argument ${arg}.`);
  }
  for (const step of [...options.skip, ...(options.only ?? [])]) {
    if (!STEPS.includes(step)) throw new Error(`Unknown step "${step}"; expected one of ${STEPS.join(', ')}.`);
  }
  return options;
}

function selectApps(options) {
  const graph = buildDependencyGraph(ROOT);
  if (options.all) return { graph, apps: [...graph.apps], why: 'every app' };
  if (options.affected) {
    const base = options.base ?? defaultBaseline();
    const decision = decideApps({ rootDir: ROOT, base, head: options.head });
    const why =
      decision.mode === 'no-baseline'
        ? `every app (no usable baseline: ${base || 'none'})`
        : `${decision.apps.length} affected app(s) since ${base}`;
    return { graph, apps: decision.apps, why, decision };
  }
  if (options.apps.length === 0) throw new Error('Pass --app <name>, --all, or --affected.');
  const unknown = options.apps.filter((app) => !graph.apps.includes(app));
  if (unknown.length > 0) throw new Error(`Unknown app(s) ${unknown.join(', ')}; expected any of ${graph.apps.join(', ')}.`);
  return { graph, apps: graph.apps.filter((app) => options.apps.includes(app)), why: 'explicit selection' };
}

// Locally the interesting question is "what would CI run for what I am about
// to push", so the default baseline is the upstream main branch when the clone
// has one, and otherwise the previous commit.
function defaultBaseline() {
  for (const candidate of ['origin/main', 'HEAD~1']) {
    const probe = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`], { cwd: ROOT, encoding: 'utf8' });
    if (probe.status === 0) return probe.stdout.trim();
  }
  return '';
}

function commandSpec(executable, args, platform = process.platform) {
  const shell = platform === 'win32' && (executable === 'npm' || executable === 'npx');
  return { command: shell ? `${executable}.cmd` : executable, args, shell };
}

function hasCommand(name) {
  const probe = spawnSync(IS_WINDOWS ? 'where' : 'which', [name], { encoding: 'utf8' });
  return probe.status === 0;
}

function run(label, executable, args, env = {}) {
  const started = Date.now();
  if (IN_ACTIONS) process.stdout.write(`::group::${label}\n`);
  process.stdout.write(`\n$ ${[executable, ...args].join(' ')}\n`);
  const command = commandSpec(executable, args);
  const result = spawnSync(command.command, command.args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: command.shell,
    env: { ...process.env, ...env },
  });
  if (IN_ACTIONS) process.stdout.write('::endgroup::\n');
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.error) throw result.error;
  return { ok: result.status === 0, seconds, status: result.status };
}

function coverageEnabled(options) {
  return !options.skip.has('coverage') && (options.coverage || Boolean(options.only?.has('coverage')));
}

function stepEnabled(step, options, app) {
  if (options.skip.has(step)) return false;
  if (options.only && !options.only.has(step)) return false;
  if (step === 'native' && app !== 'cast') return false;
  if (step === 'unit' && coverageEnabled(options)) return false;
  if (step === 'coverage') return false;
  if (step === 'launch' && !options.e2e) return false;
  if (step === 'e2e' && (!options.e2e || !e2eCommandFor(app))) return false;
  return true;
}

function planFor(app, graph, options) {
  const plan = [];
  const add = (step, label, executable, args, env) => plan.push({ step, label, executable, args, env });
  const requiresRuntime = stepEnabled('native', options, app) || stepEnabled('launch', options, app) || stepEnabled('e2e', options, app);
  if (requiresRuntime && options.skip.has('runtime')) {
    throw new Error(`${app}: runtime is required before native, launch or end-to-end tests.`);
  }
  if (stepEnabled('runtime', options, app) || requiresRuntime) {
    add('runtime', `${app}: provision Electron`, process.execPath, ['tool/ci/prepare-electron.mjs', '--app', app]);
  }
  if (stepEnabled('typecheck', options, app)) {
    add('typecheck', `${app}: root typecheck`, 'npx', ['tsc', '--noEmit']);
    add('typecheck', `${app}: workspace typecheck`, 'npm', ['run', 'typecheck', '--workspace', `apps/${app}`, '--if-present']);
  }
  if (stepEnabled('unit', options, app)) {
    add('unit', `${app}: unit tests`, 'npx', ['vitest', 'run', ...testPathsFor(app, graph)]);
  }
  if (stepEnabled('native', options, app)) {
    add('native', `${app}: NDI native tests`, 'npm', ['run', 'test:ndi-native']);
    add('native', `${app}: NDI transport tests`, 'npm', ['run', 'test:ndi-transport']);
    add('native', `${app}: NDI GPU output tests`, 'npm', ['run', 'test:ndi-gpu']);
  }
  if (stepEnabled('build', options, app)) {
    add('build', `${app}: build`, 'npm', ['run', `build:${app}`]);
  }
  // Both display-bound steps run under xvfb on Linux. CI Linux has no setuid
  // sandbox helper for most apps, so the launch smoke opts into --no-sandbox
  // itself (tool/ci/launch-smoke.mjs) and Flux's script does the same by env.
  const underDisplay = (step, label, executable, args, env) => {
    if (process.platform === 'linux' && hasCommand('xvfb-run')) add(step, label, 'xvfb-run', ['--auto-servernum', executable, ...args], env);
    else add(step, label, executable, args, env);
  };
  if (stepEnabled('launch', options, app)) {
    underDisplay('launch', `${app}: launch smoke`, process.execPath, ['tool/ci/launch-smoke.mjs', '--app', app]);
  }
  if (stepEnabled('e2e', options, app)) {
    const command = e2eCommandFor(app);
    underDisplay('e2e', `${app}: end-to-end tests`, command.executable, command.args, command.env);
  }
  return plan;
}

function sharedPlan(options) {
  const plan = [];
  if (!options.skip.has('deps') && (!options.only || options.only.has('deps'))) {
    plan.push({ step: 'deps', label: 'ensure native packages', executable: 'npm', args: ['run', 'ensure:native-deps'] });
  }
  if (!options.skip.has('lint') && (!options.only || options.only.has('lint'))) {
    plan.push({ step: 'lint', label: 'lint', executable: 'npm', args: ['run', 'lint'] });
  }
  if (!options.skip.has('architecture') && (!options.only || options.only.has('architecture'))) {
    plan.push({ step: 'architecture', label: 'architecture boundaries', executable: 'npm', args: ['run', 'check:architecture'] });
    plan.push({ step: 'architecture', label: 'architecture checker fixtures', executable: 'npm', args: ['run', 'test:architecture'] });
    plan.push({ step: 'architecture', label: 'ADR index is current', executable: 'npm', args: ['run', 'check:adr'] });
    plan.push({ step: 'architecture', label: 'repository root holds no source files', executable: 'npm', args: ['run', 'check:repo-root'] });
    plan.push({ step: 'architecture', label: '@lumacast path tables are in sync', executable: 'npm', args: ['run', 'check:paths'] });
  }
  if (coverageEnabled(options)) {
    plan.push({ step: 'coverage', label: 'whole-suite unit tests with coverage', executable: 'npm', args: ['run', 'test:coverage'] });
  }
  return plan;
}

// One Vitest process selects the union of the apps' paths. All other steps
// remain in each app's plan, including platform and integration checks.
function planForSelection(apps, graph, options) {
  if (apps.length === 0) return [];
  const unitPaths = [...new Set(apps.flatMap((app) => testPathsFor(app, graph)))];
  let unitPlanned = false;
  const appPlan = apps.flatMap((app) => planFor(app, graph, options).flatMap((entry) => {
    if (entry.step !== 'unit') return [entry];
    if (unitPlanned) return [];
    unitPlanned = true;
    return [{
      ...entry,
      label: apps.length === 1 ? entry.label : `${apps.join(', ')}: unit tests`,
      args: ['vitest', 'run', ...unitPaths],
    }];
  }));
  return [...sharedPlan(options), ...appPlan];
}

function printSummary(results) {
  const width = Math.max(...results.map((entry) => entry.label.length), 10);
  process.stdout.write('\nSummary\n');
  for (const entry of results) {
    const status = entry.ok === true ? 'ok  ' : entry.ok === false ? 'FAIL' : 'skip';
    process.stdout.write(`  ${status}  ${entry.label.padEnd(width)}  ${entry.seconds ?? ''}${entry.seconds ? 's' : ''}\n`);
  }
  if (IN_ACTIONS && process.env.GITHUB_STEP_SUMMARY) {
    const rows = results.map((entry) => `| ${entry.label} | ${entry.ok === true ? 'ok' : entry.ok === false ? 'failed' : 'skipped'} | ${entry.seconds ?? ''} |`);
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Validation steps\n\n| Step | Result | Seconds |\n| --- | --- | --- |\n${rows.join('\n')}\n`);
  }
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(2, 30).map((line) => line.replace(/^\/\/ ?/, '')).join('\n'));
    process.stdout.write('\n');
    return 0;
  }
  if (options.listSteps) {
    process.stdout.write(`${STEPS.join('\n')}\n`);
    return 0;
  }

  const { graph, apps, why, decision } = selectApps(options);
  process.stdout.write(`Apps: ${apps.join(', ') || 'none'} (${why})\n`);
  if (decision?.changes?.length) {
    for (const change of decision.changes) {
      const target = change.scope === 'all' ? 'every app' : change.scope === 'none' ? 'no app' : change.apps.join(', ');
      process.stdout.write(`  ${change.file} → ${target}\n`);
    }
  }
  if (apps.length === 0) {
    process.stdout.write('Nothing to validate.\n');
    return 0;
  }

  // Validate dependencies in the complete plan before running any steps.
  const plan = planForSelection(apps, graph, options);
  if (options.dryRun) {
    for (const entry of plan) process.stdout.write(`${entry.label}: ${[entry.executable, ...entry.args].join(' ')}\n`);
    return 0;
  }
  const results = [];
  let failed = false;
  const execute = (entry) => {
    if (failed) {
      results.push({ ...entry, ok: null });
      return;
    }
    const outcome = run(entry.label, entry.executable, entry.args, entry.env);
    results.push({ ...entry, ...outcome });
    if (!outcome.ok) {
      failed = true;
      process.stdout.write(`\n${entry.label} failed (exit ${outcome.status}).\n`);
    }
  };

  for (const entry of plan) execute(entry);
  printSummary(results);
  return failed ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

export { STEPS, SHARED_STEPS, parseArgs, planFor, planForSelection, commandSpec, e2eCommandFor, main };
