// LumaSoundboard end-to-end smoke, runnable headless (`npm run e2e:ci` in apps/soundboard; on Linux CI
// run under a virtual display). It launches the built app against a scratch library
// (LUMASOUNDBOARD_DATA_DIR) and drives the real UI: create a board, import a generated WAV through
// the real main-process import path (the native file chooser is stubbed to return the fixture),
// play it through the lumasoundboard:// media protocol, remove it, undo with the keyboard, then
// relaunch to prove the import survived and a later removal can be restored and played after restart.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { resolveAppElectron } from '../../../../tool/app-electron.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../..');
const appDir = path.join(root, 'apps/soundboard');
const undoKey = process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z';

/** Three seconds of 440 Hz, 8 kHz mono 16-bit PCM. */
export function toneWav() {
  const rate = 8000;
  const samples = rate * 3;
  const data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * index) / rate) * 12000), index * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

async function launch(profile, fixture, runtime) {
  const env = { ...process.env, LUMASOUNDBOARD_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const args = [appDir];
  // GitHub-hosted Linux runners cannot use the Chromium setuid sandbox.
  if (process.env.GITHUB_ACTIONS === 'true' && process.platform === 'linux') args.push('--no-sandbox');
  const app = await _electron.launch({ executablePath: runtime.binaryPath, args, env });
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, fixture);
  const page = await app.firstWindow();
  await page.evaluate(() => {
    const mediaElement = globalThis.HTMLMediaElement.prototype;
    const nativePlay = mediaElement.play;
    const playedSources = new Set();
    globalThis.soundboardPlayedSources = playedSources;
    mediaElement.play = function () {
      this.addEventListener('playing', () => playedSources.add(this.currentSrc), { once: true });
      return nativePlay.call(this);
    };
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  return { app, page, errors };
}

async function assertManagedPlayback({ app, page }, tile, label) {
  const soundId = await tile.getAttribute('data-sound-id');
  assert.ok(soundId, `${label} sound tile did not expose its managed sound id`);
  const url = `lumasoundboard://audio/${soundId}`;
  await page.getByRole('button', { name: 'Play tone' }).click();
  await page.getByRole('button', { name: 'Pause tone' }).waitFor({ timeout: 15_000 });
  await page.waitForFunction((source) => globalThis.soundboardPlayedSources.has(source), url);
  // The page CSP has no connect-src for the scheme, so request the range from Electron's session.
  const media = await app.evaluate(async ({ session: electronSession }, source) => {
    const response = await electronSession.defaultSession.fetch(source, { headers: { Range: 'bytes=0-3' } });
    return { status: response.status, head: await response.text() };
  }, url);
  assert.equal(media.status, 206, `${label} media protocol did not serve a byte range`);
  assert.equal(media.head, 'RIFF', `${label} media protocol served the wrong bytes`);
  await page.getByRole('button', { name: 'Stop tone' }).click();
}

async function run() {
  const runtime = resolveAppElectron('soundboard');
  const profile = await mkdtemp(path.join(tmpdir(), 'soundboard-e2e-'));
  const fixture = path.join(profile, 'tone.wav');
  await writeFile(fixture, toneWav());
  let library = path.join(profile, 'library');
  let session;
  try {
    // Launch 1: create, import, play, remove, undo.
    session = await launch(library, fixture, runtime);
    let { page } = session;
    await page.getByText('Your soundboard begins here').waitFor({ timeout: 60_000 });
    const boardName = page.getByRole('textbox', { name: 'Board name', exact: true });
    assert.equal(await boardName.count(), 1, 'first run should expose one board-name field');
    assert.equal(await page.getByRole('button', { name: 'Create board', exact: true }).count(), 1, 'first run should expose one create action');
    const artifactDir = process.env.SOUNDBOARD_E2E_ARTIFACT_DIR;
    if (artifactDir) {
      await mkdir(artifactDir, { recursive: true });
      await page.screenshot({ path: path.join(artifactDir, 'soundboard-first-run.png'), fullPage: true });
    }
    await boardName.fill('Effects');
    await boardName.press('Enter');
    const boardRow = page.getByRole('button', { name: 'Effects', exact: true });
    await boardRow.waitFor({ timeout: 15_000 });
    assert.equal(await boardRow.evaluate((element) => element.ownerDocument.activeElement === element), true, 'creating a board should move focus to its sidebar row');
    await page.getByRole('button', { name: 'Add sounds' }).first().click();
    const tile = page.getByRole('group', { name: 'Sound tone' });
    await tile.waitFor({ timeout: 15_000 });

    await assertManagedPlayback(session, tile, 'initial');

    await page.getByRole('button', { name: 'More actions for tone' }).click();
    await page.getByRole('menuitem', { name: 'Remove sound' }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByText(/kept for 30 days/).waitFor();
    await confirm.getByRole('button', { name: 'Remove' }).click();
    await tile.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Recently removed (1)' }).waitFor();
    await page.locator('body').press(undoKey);
    await tile.waitFor({ timeout: 15_000 });
    assert.deepEqual(session.errors, [], 'the page logged errors');
    await session.app.close();

    // The manifest and managed audio are self-contained; changing the data-directory path must not break playback.
    const relocatedLibrary = path.join(profile, 'relocated-library');
    await rename(library, relocatedLibrary);
    await rm(fixture);
    library = relocatedLibrary;

    // Launch 2: play the relocated managed copy, then remove it and restore it after another relaunch.
    session = await launch(library, fixture, runtime);
    page = session.page;
    const relocatedTile = page.getByRole('group', { name: 'Sound tone' });
    await relocatedTile.waitFor({ timeout: 60_000 });
    await assertManagedPlayback(session, relocatedTile, 'relocated');
    await page.getByRole('button', { name: 'More actions for tone' }).click();
    await page.getByRole('menuitem', { name: 'Remove sound' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('group', { name: 'Sound tone' }).waitFor({ state: 'detached' });
    await session.app.close();

    session = await launch(library, fixture, runtime);
    page = session.page;
    await page.getByRole('button', { name: 'Recently removed (1)' }).click({ timeout: 60_000 });
    const removedDialog = page.getByRole('dialog', { name: 'Recently removed' });
    await removedDialog.waitFor();
    await removedDialog.getByRole('button', { name: 'Restore tone' }).click();
    const restoredTile = page.getByRole('group', { name: 'Sound tone' });
    await restoredTile.waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Recently removed (0)' }).waitFor({ timeout: 15_000 });
    await assertManagedPlayback(session, restoredTile, 'restored');
    assert.deepEqual(session.errors, [], 'the page logged errors after relaunch');
    await session.app.close();
    session = undefined;

    const audio = await readdir(path.join(library, 'audio'));
    assert.equal(audio.length, 1, 'expected exactly one managed audio file');
    console.log(JSON.stringify({ ok: true, electron: runtime.version, audio }));
  } finally {
    try { await session?.app.close(); }
    finally { await rm(profile, { recursive: true, force: true }); }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
