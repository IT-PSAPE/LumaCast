#!/usr/bin/env node

// Launch smoke: starts the built Electron app exactly as shipped (its
// package.json `main`, the app's pinned Electron), with a throwaway profile,
// and proves the process is alive, a first window appears, its renderer
// finishes loading and paints something, and no renderer crashes during a
// short settle period. It is the cheapest check that catches the failures unit
// tests cannot: a main-process throw at startup, a preload that fails to load,
// a renderer bundle that does not boot, a window that never shows.
//
//   node tool/ci/launch-smoke.mjs --app <name> [--timeout <ms>] [--settle <ms>]
//
// Build first (`npm run build:<app>`); tool/ci/run.mjs does that, and runs this
// as its `launch` step under xvfb on Linux.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_SETTLE_MS = 3_000;

export function parseLaunchArgs(argv) {
  const options = { app: null, timeoutMs: DEFAULT_TIMEOUT_MS, settleMs: DEFAULT_SETTLE_MS };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} expects a value.`);
      return argv[index];
    };
    if (arg === '--app') options.app = next();
    else if (arg === '--timeout') options.timeoutMs = Number(next());
    else if (arg === '--settle') options.settleMs = Number(next());
    else throw new Error(`Unknown argument ${arg}.`);
  }
  if (!options.app) throw new Error('Pass --app <name>.');
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) throw new Error('--timeout must be a positive number.');
  if (!Number.isFinite(options.settleMs) || options.settleMs < 0) throw new Error('--settle must be a non-negative number.');
  return options;
}

/**
 * The environment and arguments that confine the launched app to a scratch
 * profile. Apps resolve their user-data directory differently (Chromium's
 * `--user-data-dir`, `app.getPath('appData')`), so the profile is pointed at
 * the scratch directory through every channel.
 */
export function profileLaunchConfig(profileDir, { platform = process.platform, noSandbox = false } = {}) {
  const args = [`--user-data-dir=${profileDir}`];
  if (noSandbox) args.push('--no-sandbox');
  const env = {
    HOME: profileDir,
    XDG_CONFIG_HOME: path.join(profileDir, 'config'),
    XDG_CACHE_HOME: path.join(profileDir, 'cache'),
    ...(platform === 'win32' ? { APPDATA: path.join(profileDir, 'appdata'), LOCALAPPDATA: path.join(profileDir, 'localappdata') } : {}),
  };
  return { args, env };
}

export async function launchSmoke(appName, { timeoutMs = DEFAULT_TIMEOUT_MS, settleMs = DEFAULT_SETTLE_MS, rootDir = ROOT } = {}) {
  const appDir = path.join(rootDir, 'apps', appName);
  const manifest = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  const mainFile = path.join(appDir, manifest.main);
  if (!fs.existsSync(mainFile)) throw new Error(`${appName}: ${path.relative(rootDir, mainFile)} is missing; run "npm run build:${appName}" first.`);

  const rootRequire = createRequire(path.join(rootDir, 'package.json'));
  const { _electron: electron } = rootRequire('playwright');
  // The app's own Electron, never whichever one another workspace hoisted.
  const electronBinary = createRequire(path.join(appDir, 'package.json'))('electron');

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), `lumacast-launch-${appName}-`));
  const noSandbox = process.platform === 'linux' && (process.env.GITHUB_ACTIONS === 'true' || process.env.LAUNCH_SMOKE_NO_SANDBOX === '1');
  const profile = profileLaunchConfig(profileDir, { noSandbox });
  const problems = [];
  let electronApp;
  try {
    electronApp = await electron.launch({
      executablePath: electronBinary,
      args: [appDir, ...profile.args],
      env: { ...process.env, ...profile.env },
      timeout: timeoutMs,
    });
    let exited = null;
    electronApp.process().once('exit', (code, signal) => { exited = { code, signal }; });

    const page = await electronApp.firstWindow({ timeout: timeoutMs });
    page.on('crash', () => problems.push('renderer crashed'));
    page.on('pageerror', (error) => problems.push(`uncaught renderer error: ${error.message}`));
    await page.waitForLoadState('domcontentloaded', { timeout: timeoutMs });
    await new Promise((resolve) => setTimeout(resolve, settleMs));

    if (exited) problems.push(`app exited during startup (code ${exited.code}, signal ${exited.signal})`);
    const painted = await page.evaluate(() => {
      const root = document.getElementById('root') ?? document.body;
      return { ready: document.readyState, children: root.childElementCount, text: (document.body.innerText ?? '').trim().length };
    });
    if (painted.ready !== 'complete' && painted.ready !== 'interactive') problems.push(`document never finished loading (${painted.ready})`);
    if (painted.children === 0 && painted.text === 0) problems.push('renderer produced no content');
    const crashed = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.isCrashed()).length);
    if (crashed > 0) problems.push(`${crashed} window(s) report a crashed renderer`);
    return { app: appName, windows: electronApp.windows().length, problems };
  } finally {
    if (electronApp) {
      // app.exit skips beforeunload/close prompts (Stream asks before closing a live workspace), which a graceful close would trip over.
      await electronApp.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await electronApp.close().catch(() => {});
    }
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
}

async function main(argv) {
  const options = parseLaunchArgs(argv);
  const result = await launchSmoke(options.app, options);
  if (result.problems.length > 0) {
    process.stderr.write(`${options.app}: launch smoke failed\n${result.problems.map((p) => `  - ${p}`).join('\n')}\n`);
    return 1;
  }
  process.stdout.write(`${options.app}: launched, ${result.windows} window(s), renderer painted, no crash\n`);
  return 0;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => { process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`); process.exitCode = 1; },
  );
}
