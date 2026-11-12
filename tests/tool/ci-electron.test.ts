// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareAppElectron, main } from '../../tool/ci/prepare-electron.mjs';
import { commandSpec, e2eCommandFor, parseArgs, planFor } from '../../tool/ci/run.mjs';
import type { DependencyGraph } from '../../tool/ci/affected-apps.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const roots: string[] = [];
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-electron-'));
  roots.push(root);
  const app = path.join(root, 'apps/cast');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ devDependencies: { electron: '44.10.2' } }));
  return { root, app };
}
function electron(directory: string, version = '44.10.2', lazy = false) {
  const packageDirectory = path.join(directory, 'node_modules/electron');
  fs.mkdirSync(packageDirectory, { recursive: true });
  fs.writeFileSync(path.join(packageDirectory, 'package.json'), JSON.stringify({ name: 'electron', version, main: 'index.js' }));
  const binaryPath = path.join(packageDirectory, 'dist with spaces', 'electron');
  const sandboxPath = path.join(path.dirname(binaryPath), 'chrome-sandbox');
  const create = `const fs=require('node:fs');fs.mkdirSync(${JSON.stringify(path.dirname(binaryPath))},{recursive:true});fs.writeFileSync(${JSON.stringify(binaryPath)},'binary');fs.writeFileSync(${JSON.stringify(sandboxPath)},'helper');fs.writeFileSync(require('node:path').join(__dirname,'path.txt'),'dist with spaces/electron');`;
  fs.writeFileSync(path.join(packageDirectory, 'index.js'), `${lazy ? create : ''}module.exports=${JSON.stringify(binaryPath)};`);
  if (!lazy) {
    fs.mkdirSync(path.dirname(binaryPath));
    fs.writeFileSync(binaryPath, 'binary');
    fs.writeFileSync(sandboxPath, 'helper');
  }
  return { binaryPath, sandboxPath, packagePath: fs.realpathSync(path.join(packageDirectory, 'package.json')), version };
}
beforeEach(() => { vi.spyOn(childProcess, 'execFileSync').mockReturnValue('44.10.2\n'); });
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe('selected app Electron provisioning', () => {
  it.each([false, true])('resolves the sandbox beside the actual runtime, nested=%s', (nested) => {
    const { root, app } = fixture();
    if (nested) electron(root, '35.7.5');
    const expected = electron(nested ? app : root);
    expect(prepareAppElectron('cast', { rootDir: root, platform: 'linux' })).toEqual(expected);
    expect(childProcess.execFileSync).toHaveBeenCalledWith(expected.binaryPath, ['-p', 'process.versions.electron'],
      expect.objectContaining({ env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: '1' }) }));
  });

  it('requires the lazy package before checking its previously missing helper', () => {
    const { root } = fixture(); const expected = electron(root, '44.10.2', true);
    expect(fs.existsSync(expected.sandboxPath)).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(expected.packagePath), 'path.txt'))).toBe(false);
    expect(prepareAppElectron('cast', { rootDir: root, platform: 'linux' })).toEqual(expected);
    expect(fs.readFileSync(expected.sandboxPath, 'utf8')).toBe('helper');
  });

  it('rejects installer, package-version, binary-version and execution failures', () => {
    const { root } = fixture(); const runtime = electron(root);
    fs.writeFileSync(path.join(path.dirname(runtime.packagePath), 'index.js'), "throw new Error('synthetic install failed');");
    expect(() => prepareAppElectron('cast', { rootDir: root })).toThrow('synthetic install failed');
    const second = fixture(); electron(second.root, '35.7.5');
    expect(() => prepareAppElectron('cast', { rootDir: second.root })).toThrow('resolved 35.7.5');
    const third = fixture(); electron(third.root);
    vi.mocked(childProcess.execFileSync).mockReturnValueOnce('35.7.5\n');
    expect(() => prepareAppElectron('cast', { rootDir: third.root })).toThrow('binary 44.10.2, got 35.7.5');
    vi.mocked(childProcess.execFileSync).mockImplementationOnce(() => { throw new Error('binary could not execute'); });
    expect(() => prepareAppElectron('cast', { rootDir: third.root })).toThrow('binary could not execute');
  });

  it('validates a regular Linux helper and does not require it on Mac or Windows', () => {
    const { root } = fixture(); const runtime = electron(root); fs.unlinkSync(runtime.sandboxPath);
    expect(() => prepareAppElectron('cast', { rootDir: root, platform: 'linux' })).toThrow('chrome-sandbox');
    fs.mkdirSync(runtime.sandboxPath);
    expect(() => prepareAppElectron('cast', { rootDir: root, platform: 'linux' })).toThrow('not a regular file');
    for (const platform of ['darwin', 'win32'] as const) {
      expect(prepareAppElectron('cast', { rootDir: root, platform }).sandboxPath).toBeNull();
    }
  });

  it('writes paths with spaces directly to GitHub outputs and propagates output errors', () => {
    const { root } = fixture(); const runtime = electron(root, '44.10.2', true);
    const output = path.join(root, 'github output');
    main(['--github-output'], { APP: 'cast', GITHUB_OUTPUT: output }, { rootDir: root, platform: 'linux' });
    expect(fs.readFileSync(output, 'utf8')).toContain(`sandbox_path=${runtime.sandboxPath}\n`);
    expect(() => main(['--app', 'cast', '--github-output'], { GITHUB_OUTPUT: root }, { rootDir: root, platform: 'linux' })).toThrow();
    expect(() => main(['--app', '../cast'], {}, { rootDir: root })).toThrow('workspace name');
  });

  it('returns a nonzero CLI status on an installer failure without reaching a binary probe', () => {
    const { root } = fixture(); const runtime = electron(root);
    fs.writeFileSync(path.join(path.dirname(runtime.packagePath), 'index.js'), "throw new Error('synthetic install failed');");
    fs.mkdirSync(path.join(root, 'tool/ci'), { recursive: true });
    for (const rel of ['tool/ci/prepare-electron.mjs', 'tool/app-electron.mjs']) fs.copyFileSync(path.join(ROOT, rel), path.join(root, rel));
    const result = childProcess.spawnSync(process.execPath, ['tool/ci/prepare-electron.mjs', '--app', 'cast'], { cwd: root, encoding: 'utf8' });
    expect(result.status).toBe(1); expect(result.stderr).toContain('synthetic install failed');
    expect(result.stdout).not.toContain('ready');
  });
});

describe('local runtime prerequisites', () => {
  const graph: DependencyGraph = { apps: ['cast'], packages: [], appPackages: new Map([['cast', new Set()]]), packageEdges: new Map(), dependents: new Map() };
  it.each(['native', 'e2e'])('provisions before --only %s consumers', (step) => {
    const plan = planFor('cast', graph, parseArgs(['--app', 'cast', '--e2e', '--only', step]));
    expect(plan[0]).toMatchObject({ step: 'runtime', executable: process.execPath, args: ['tool/ci/prepare-electron.mjs', '--app', 'cast'] });
    expect(plan.slice(1).every((entry) => entry.step === step)).toBe(true);
  });
  it('plans Flux end-to-end through its workspace script', () => {
    const flux: DependencyGraph = { ...graph, apps: ['flux', 'soundboard'], appPackages: new Map([['flux', new Set()], ['soundboard', new Set()]]) };
    const plan = planFor('flux', flux, parseArgs(['--app', 'flux', '--e2e', '--only', 'e2e']));
    const e2e = plan.find((entry) => entry.step === 'e2e')!;
    expect([e2e.executable, ...e2e.args].join(' ')).toMatch(/(^| )npm run e2e --workspace apps\/flux$/);
    expect(planFor('flux', flux, parseArgs(['--app', 'flux'])).some((entry) => entry.step === 'e2e')).toBe(false);
  });
  it('plans an end-to-end step only for apps with a suite, discovered from e2e:ci', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-command-'));
    roots.push(root);
    for (const [app, scripts] of [['alpha', { 'e2e:ci': 'node e2e.mjs' }], ['beta', { build: 'x' }]] as const) {
      fs.mkdirSync(path.join(root, 'apps', app), { recursive: true });
      fs.writeFileSync(path.join(root, 'apps', app, 'package.json'), JSON.stringify({ scripts }));
    }
    expect(e2eCommandFor('alpha', root)).toEqual({ executable: 'npm', args: ['run', 'e2e:ci', '--workspace', 'apps/alpha'], env: {} });
    expect(e2eCommandFor('beta', root)).toBeNull();
    expect(e2eCommandFor('missing', root)).toBeNull();
    expect(e2eCommandFor('cast', root)).toMatchObject({ executable: 'npx', args: ['playwright', 'test'] });
    expect(e2eCommandFor('stream')).toMatchObject({ args: ['run', 'e2e:ci', '--workspace', 'apps/stream'] });
    expect(e2eCommandFor('chord')).toMatchObject({ args: ['run', 'e2e:ci', '--workspace', 'apps/chord'] });
  });
  it('wires an end-to-end step for every app that declares an e2e script, so a new script is never left out of CI', () => {
    for (const app of fs.readdirSync(path.join(ROOT, 'apps'))) {
      const manifestPath = path.join(ROOT, 'apps', app, 'package.json');
      if (!fs.existsSync(manifestPath)) continue;
      const scripts = (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
      const declares = app === 'cast' || 'e2e:ci' in scripts || (app === 'flux' && 'e2e' in scripts);
      expect(e2eCommandFor(app) !== null, `${app}: e2e wiring should follow its declared scripts`).toBe(declares);
    }
  });
  it('plans a launch smoke for every app under --e2e only, after the build, with the runtime provisioned first', () => {
    const apps: DependencyGraph = { ...graph, apps: ['cloud'], appPackages: new Map([['cloud', new Set()]]) };
    expect(planFor('cloud', apps, parseArgs(['--app', 'cloud'])).some((entry) => entry.step === 'launch')).toBe(false);
    const plan = planFor('cloud', apps, parseArgs(['--app', 'cloud', '--e2e']));
    const steps = plan.map((entry) => entry.step);
    expect(steps.indexOf('launch')).toBeGreaterThan(steps.indexOf('build'));
    const launch = plan.find((entry) => entry.step === 'launch')!;
    expect([launch.executable, ...launch.args].join(' ')).toMatch(/launch-smoke\.mjs --app cloud$/);
    expect(steps[0]).toBe('runtime');
  });
  it.each(['typecheck', 'architecture'])('does not download a runtime for --only %s', (step) => {
    expect(planFor('cast', graph, parseArgs(['--app', 'cast', '--only', step])).some((entry) => entry.step === 'runtime')).toBe(false);
  });
  it('rejects skipping a required runtime and permits a selection with no runtime consumer', () => {
    expect(() => planFor('cast', graph, parseArgs(['--app', 'cast', '--only', 'native', '--skip', 'runtime']))).toThrow('runtime is required');
    expect(planFor('cast', graph, parseArgs(['--app', 'cast', '--only', 'build', '--skip', 'runtime']))[0].step).toBe('build');
  });
  it('runs Node helper paths with spaces as argv without a Windows shell', () => {
    const executable = 'C:\\Program Files\\nodejs\\node.exe';
    const args = ['tool/ci/prepare-electron.mjs', '--app', 'cast'];
    expect(commandSpec(executable, args, 'win32')).toEqual({ command: executable, args, shell: false });
    expect(commandSpec('npm', ['run', 'build:cast'], 'win32')).toEqual({ command: 'npm.cmd', args: ['run', 'build:cast'], shell: true });
  });
  it('stops local native stages when the actual runtime preparation process fails', () => {
    const { root } = fixture();
    const result = childProcess.spawnSync(process.execPath, ['tool/ci/run.mjs', '--app', 'cast', '--only', 'native'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: path.join(root, 'missing runtime') },
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('cast: provision Electron failed');
    expect(result.stdout).toMatch(/skip\s+cast: NDI native tests/);
    expect(result.stdout).not.toContain('$ npm run test:ndi-native');
  });
});
