// LumaSoundboard end-to-end smoke, runnable headless (`npm run e2e:ci` in apps/soundboard; on Linux CI
// run under a virtual display). It launches the built app against a scratch library
// (LUMASOUNDBOARD_DATA_DIR) and drives the real UI: create a board, import a generated WAV through
// the real main-process import path (the native file chooser is stubbed to return the fixture),
// play it through the lumasoundboard:// media protocol, remove it, undo with the keyboard, then
// relaunch to prove the import survived and a later removal can be restored and played after restart.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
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

async function launch(profile, fixture, runtime, initialDialogResponses = [fixture]) {
  const env = { ...process.env, LUMASOUNDBOARD_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const args = [appDir];
  // GitHub-hosted Linux runners cannot use the Chromium setuid sandbox.
  if (process.env.GITHUB_ACTIONS === 'true' && process.platform === 'linux') args.push('--no-sandbox');
  const app = await _electron.launch({ executablePath: runtime.binaryPath, args, env });
  await app.evaluate(({ dialog, shell }, responses) => {
    globalThis.soundboardDialogResponses = responses;
    dialog.showOpenDialog = async () => {
      const file = globalThis.soundboardDialogResponses.shift();
      return file ? { canceled: false, filePaths: [file] } : { canceled: true, filePaths: [] };
    };
    shell.showItemInFolder = () => {};
  }, initialDialogResponses);
  const page = await app.firstWindow();
  function installPlaybackProbe() {
    if (globalThis.soundboardPlayedSources) return;
    const mediaElement = globalThis.HTMLMediaElement.prototype;
    const nativePlay = mediaElement.play;
    const playedSources = new Set();
    globalThis.soundboardPlayedSources = playedSources;
    mediaElement.play = function () {
      this.addEventListener('playing', () => playedSources.add(this.currentSrc), { once: true });
      return nativePlay.call(this);
    };
  }
  await page.addInitScript(installPlaybackProbe);
  await page.evaluate(installPlaybackProbe);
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
  const transferRoot = await mkdtemp(path.join(tmpdir(), 'soundboard-transfer-'));
  const secondProfile = await mkdtemp(path.join(tmpdir(), 'soundboard-e2e-second-'));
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

    const originalBoard = await page.evaluate(async () => {
      const library = await globalThis.soundboard.load();
      const board = library.boards.find((item) => item.name === 'Effects');
      const sound = board?.sounds.find((item) => item.name === 'tone');
      if (!board || !sound) throw new Error('Expected the imported soundboard tile.');
      await globalThis.soundboard.updateSound(board.id, sound.id, {
        startTime: 0.25,
        endTime: 1.5,
        loop: true,
        shortcut: { code: 'KeyD', ctrl: true, alt: false, shift: false, meta: false },
      });
      return { boardId: board.id, soundId: sound.id };
    });

    await assertManagedPlayback(session, tile, 'initial');

    const exportParent = path.join(profile, 'board-exports');
    await mkdir(exportParent);
    await session.app.evaluate((_electron, parent) => { globalThis.soundboardDialogResponses.push(parent); }, exportParent);
    const boardRowContainer = page.locator(`[data-board-id="${originalBoard.boardId}"]`);
    await boardRowContainer.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Export board…' }).click();
    try {
      await page.getByText('Board exported').waitFor({ timeout: 15_000 });
    } catch (error) {
      throw new Error(`${error.message}\nSoundboard UI after export: ${await page.locator('body').innerText()}\nRenderer errors: ${session.errors.join('\n')}`, { cause: error });
    }
    const portableFolderName = (await readdir(exportParent)).find((name) => name.startsWith('Effects (Portable)'));
    assert.ok(portableFolderName, 'export should create a portable folder');
    const packagePath = path.join(exportParent, portableFolderName);
    const portableManifest = JSON.parse(await readFile(path.join(packagePath, 'board.json'), 'utf8'));
    assert.equal(portableManifest.board.sounds[0].playback.startTime, 0.25);
    assert.equal(portableManifest.board.sounds[0].playback.endTime, 1.5);
    assert.equal(portableManifest.board.sounds[0].playback.loop, true);
    assert.deepEqual(portableManifest.board.sounds[0].playback.shortcut, { code: 'KeyD', ctrl: true, alt: false, shift: false, meta: false });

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

    const movedPackage = path.join(transferRoot, 'Moved portable board');
    await rename(packagePath, movedPackage);
    await rm(profile, { recursive: true, force: true });

    // Launch a fresh second profile after the entire source profile and source WAV are gone.
    const secondLibrary = path.join(secondProfile, 'library');
    session = await launch(secondLibrary, fixture, runtime, []);
    page = session.page;
    await page.waitForLoadState('domcontentloaded');
    await session.app.evaluate((_electron, folder) => { globalThis.soundboardDialogResponses.push(folder); }, movedPackage);
    await page.getByRole('button', { name: 'Import board…' }).click();
    const importedTile = page.getByRole('group', { name: 'Sound tone' });
    await importedTile.waitFor({ timeout: 60_000 });
    const importedState = await page.evaluate(async () => {
      const library = await globalThis.soundboard.load();
      const board = library.boards.find((item) => item.name === 'Effects');
      const sound = board?.sounds.find((item) => item.name === 'tone');
      if (!board || !sound) throw new Error('Imported board or sound was missing.');
      return { boardId: board.id, soundId: sound.id, playback: sound.playback };
    });
    assert.notEqual(importedState.boardId, originalBoard.boardId, 'import should assign a fresh board id');
    assert.notEqual(importedState.soundId, originalBoard.soundId, 'import should assign a fresh sound id');
    assert.deepEqual(importedState.playback, { startTime: 0.25, endTime: 1.5, loop: true, shortcut: { code: 'KeyD', ctrl: true, alt: false, shift: false, meta: false } });
    assert.deepEqual(session.errors, [], 'the page logged errors after importing the portable board');
    const transferArtifactDir = process.env.SOUNDBOARD_E2E_ARTIFACT_DIR;
    if (transferArtifactDir) {
      await mkdir(transferArtifactDir, { recursive: true });
      await page.screenshot({ path: path.join(transferArtifactDir, 'soundboard-portable-board-imported.png'), fullPage: true });
    }
    await session.app.close();

    session = await launch(secondLibrary, fixture, runtime, []);
    page = session.page;
    const importedAfterRelaunch = page.getByRole('group', { name: 'Sound tone' });
    await importedAfterRelaunch.waitFor({ timeout: 60_000 });
    await assertManagedPlayback(session, importedAfterRelaunch, 'imported after relaunch');
    assert.deepEqual(session.errors, [], 'the page logged errors after relaunching the imported board');
    await session.app.close();
    session = undefined;

    const audio = await readdir(path.join(secondLibrary, 'audio'));
    assert.equal(audio.length, 1, 'expected exactly one imported managed audio file');
    console.log(JSON.stringify({ ok: true, electron: runtime.version, audio, portableBoard: importedState.boardId }));
  } finally {
    try { await session?.app.close(); }
    finally {
      await Promise.all([
        rm(profile, { recursive: true, force: true }),
        rm(transferRoot, { recursive: true, force: true }),
        rm(secondProfile, { recursive: true, force: true }),
      ]);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
