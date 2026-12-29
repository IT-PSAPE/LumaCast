import { expect, test, type Page } from '@playwright/test';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const appDir = path.resolve('apps/cast');
const executablePath: string = createRequire(path.join(appDir, 'package.json'))('electron');

interface Machine {
  directory: string;
  app: ElectronApplication;
  page: Page;
  problems: string[];
}

/** A separate copy of LumaCast with its own library. They find each other over this computer's network. */
async function launch(name: string): Promise<Machine> {
  const directory = await mkdtemp(path.join(os.tmpdir(), `cast-session-${name}-`));
  const noSandbox = process.platform === 'linux' && (process.env.GITHUB_ACTIONS === 'true' || process.env.LAUNCH_SMOKE_NO_SANDBOX === '1');
  const { profileLaunchConfig } = await import('../../../../tool/ci/launch-smoke.mjs');
  const profile = profileLaunchConfig(directory, { noSandbox });
  const app = await electron.launch({
    executablePath, args: [appDir, ...profile.args], env: { ...process.env, ...profile.env, ELECTRON_RENDERER_URL: '' },
  });
  const page = await app.firstWindow();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('crash', () => problems.push('Renderer crashed'));
  return { directory, app, page, problems };
}

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const playlists = (page: Page) => page.getByRole('list', { name: 'Playlists' }).getByRole('button');
const slide = (page: Page) => page.getByRole('grid', { name: 'Slides' }).getByRole('button', { name: '1', exact: true });

/** Something is on Program, the picture above the clear buttons. LumaCast's own dark surfaces do not count. */
const programHasPicture = (page: Page) => page.getByRole('toolbar', { name: 'Clear layers' }).evaluate((toolbar) => {
  let panel = toolbar.parentElement;
  while (panel && !panel.querySelector('canvas')) panel = panel.parentElement;
  const canvas = panel?.querySelector('canvas');
  if (!canvas?.width || !canvas.height) return false;
  const sample = document.createElement('canvas');
  sample.width = 160;
  sample.height = 90;
  const context = sample.getContext('2d')!;
  context.drawImage(canvas, 0, 0, sample.width, sample.height);
  return context.getImageData(0, 0, sample.width, sample.height).data.some((value, index) => index % 4 !== 3 && value > 60);
});

/** The host's picture has arrived and is not black. */
const monitorHasPicture = (page: Page, monitor: 'Preview' | 'Program') => page.getByRole('figure', { name: new RegExp(`^${monitor}`) })
  .locator('img, canvas').first().evaluate((picture) => {
    const sample = document.createElement('canvas');
    sample.width = 480;
    sample.height = 270;
    const context = sample.getContext('2d')!;
    context.drawImage(picture as HTMLImageElement | HTMLCanvasElement, 0, 0, sample.width, sample.height);
    return context.getImageData(0, 0, sample.width, sample.height).data.some((value, index) => index % 4 !== 3 && value > 100);
  }, undefined, { timeout: 1_000 }).catch(() => false);

test('two operators share a project, hand over Show, and carry on when the host is gone', async () => {
  test.setTimeout(150_000);
  const machines = await Promise.all([launch('host'), launch('guest')]);
  const [host, guest] = machines as [Machine, Machine];
  try {
    await test.step('both say who they are', async () => {
      for (const [{ page }, name] of [[host, 'Ana'], [guest, 'Ben']] as const) {
        await button(page, 'Session').click();
        await button(page, 'Open Account settings').click();
        await page.getByRole('textbox', { name: 'Name' }).fill(name);
        await page.keyboard.press('Enter');
        await page.getByRole('radio', { name: 'Show', exact: true }).or(button(page, 'Show')).first().click();
      }
    });

    await test.step('the guest finds the session and is let in from the notice', async () => {
      await button(host.page, 'Session').click();
      await button(host.page, 'Start Session').click();
      await expect(button(host.page, 'End Session')).toBeVisible();
      await host.page.keyboard.press('Escape');

      await button(guest.page, 'Session').click();
      await button(guest.page, 'Join Ana’s Session').click();
      await expect(guest.page.getByText('Waiting for Ana')).toBeVisible();
      await expect(host.page.getByText('Ben wants to join')).toBeVisible();
      await button(host.page, 'Accept').click();
      await expect(host.page.getByRole('group', { name: 'Ben', exact: true }).getByText('Viewer')).toBeVisible({ timeout: 20_000 });
      await expect(button(guest.page, 'Leave')).toBeVisible({ timeout: 20_000 });
      await button(guest.page, 'Leave').click();
      await expect(button(guest.page, 'Start Session')).toBeVisible({ timeout: 20_000 });
      await guest.page.keyboard.press('Escape');
    });

    await test.step('the host invites the guest back, who accepts in the notice', async () => {
      const field = host.page.getByRole('combobox', { name: 'Invite by name or ID' });
      await expect(async () => {
        await field.fill('');
        await field.pressSequentially('Ben');
        await expect(host.page.getByRole('option', { name: /^Ben/ })).toBeEnabled({ timeout: 1_000 });
      }).toPass({ timeout: 20_000 });
      await host.page.keyboard.press('Enter');
      await button(host.page, 'Invite').click();
      await expect(host.page.getByText('Invited', { exact: true })).toBeVisible();
      await expect(guest.page.getByText('Ana invited you to join')).toBeVisible();
      await button(guest.page, 'Accept').click();
      await expect(button(guest.page, 'Leave')).toBeVisible({ timeout: 20_000 });
      await expect(host.page.getByText('Invited', { exact: true })).toHaveCount(0);
      await guest.page.keyboard.press('Escape');
      await host.page.keyboard.press('Escape');
    });

    await test.step('the guest sees the show and cannot change it', async () => {
      for (const { page } of [host, guest]) await button(page, 'Welcome Slides').last().click();
      await slide(host.page).click();
      await expect.poll(() => programHasPicture(guest.page)).toBe(true);
      await expect(guest.page.getByText('Ana controls Show').first()).toBeVisible();
      await expect(button(guest.page, 'Clear all layers')).toBeDisabled();
      await button(host.page, 'Clear all layers').click();
      await expect.poll(() => programHasPicture(guest.page)).toBe(false);
      await slide(guest.page).click();
      await guest.page.waitForTimeout(500);
      expect(await programHasPicture(host.page)).toBe(false);
    });

    await test.step('the guest asks for Show, gets it, and runs the host', async () => {
      await button(guest.page, 'Session, 2 operators').click();
      await button(guest.page, 'Request').click();
      await guest.page.getByRole('menuitem', { name: 'Show' }).click();
      await expect(guest.page.getByText('Viewer, asked for Show')).toBeVisible();
      await button(host.page, 'Accept').click();
      await expect(host.page.getByText('Ben wants to control Show')).toHaveCount(0);
      await guest.page.keyboard.press('Escape');
      await expect(host.page.getByText('Ben controls Show').first()).toBeVisible();
      await slide(guest.page).click();
      await expect.poll(() => programHasPicture(host.page)).toBe(true);
      await expect.poll(() => programHasPicture(guest.page)).toBe(true);
    });

    await test.step('media and edits reach the other operator', async () => {
      await host.page.getByRole('tab', { name: 'Images' }).click();
      const file = path.join(host.directory, 'shared.png');
      await host.page.screenshot({ path: file, clip: { x: 0, y: 0, width: 600, height: 300 } });
      await host.page.locator('input[type=file]').setInputFiles(file);
      await guest.page.getByRole('tab', { name: 'Images' }).click();
      const picture = guest.page.getByRole('img', { name: 'shared.png', exact: true });
      await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth).catch(() => 0), { timeout: 15_000 }).toBeGreaterThan(0);
      await expect(playlists(host.page)).toHaveCount(1);
      await button(guest.page, 'New playlist').click();
      await expect(playlists(host.page)).toHaveCount(2);
      await expect(playlists(guest.page)).toHaveCount(2);
    });

    await test.step('the guest watches the host’s Stream', async () => {
      await button(host.page, 'Stream').click();
      const studio = host.page.locator('[data-ui-region="stream-host"]');
      await studio.getByRole('tab', { name: 'Sources', exact: true }).click();
      await studio.getByRole('button', { name: 'Add source', exact: true }).first().click();
      await button(host.page, 'Text').click();
      await button(guest.page, 'Stream').click();
      await expect(guest.page.getByText('Ana controls Stream')).toBeVisible({ timeout: 20_000 });
      await expect(button(guest.page, 'Transition scene')).toBeDisabled();
      await expect.poll(() => monitorHasPicture(guest.page, 'Preview'), { timeout: 15_000 }).toBe(true);
      await button(host.page, 'Transition scene').click();
      await expect.poll(() => monitorHasPicture(guest.page, 'Program'), { timeout: 15_000 }).toBe(true);
      await button(guest.page, 'Show').click();
    });

    await test.step('the guest takes over with the show still on', async () => {
      host.app.process().kill('SIGKILL');
      await expect(guest.page.getByText('You are now hosting the session')).toBeVisible({ timeout: 20_000 });
      expect(await programHasPicture(guest.page)).toBe(true);
      await expect(playlists(guest.page)).toHaveCount(2);
      await expect(button(guest.page, 'Clear all layers')).toBeEnabled();
    });

    await test.step('ending it brings back the guest’s own library', async () => {
      await button(guest.page, 'Open Session').click();
      await button(guest.page, 'End Session').click();
      const confirm = guest.page.getByRole('alertdialog').or(guest.page.getByRole('dialog', { name: 'End this session?' })).last();
      await confirm.getByRole('button', { name: 'End Session' }).click();
      await expect(guest.page.getByRole('region', { name: 'Copy' })).toBeVisible();
      await guest.page.keyboard.press('Escape');
      await expect(playlists(guest.page)).toHaveCount(1);
      expect(await programHasPicture(guest.page)).toBe(false);
    });
    expect([...host.problems, ...guest.problems]).toEqual([]);
  } catch (error) {
    for (const { page, directory } of machines) await page.screenshot({ path: test.info().outputPath(`${path.basename(directory)}.png`) }).catch(() => undefined);
    throw error;
  } finally {
    await Promise.all(machines.map(async ({ app, directory }) => {
      await app.close().catch(() => undefined);
      await rm(directory, { force: true, recursive: true });
    }));
  }
});

test('an operator continues without a next host that lets nobody in, which then keeps its copy and follows', async () => {
  test.setTimeout(180_000);
  const machines = await Promise.all([launch('host'), launch('next'), launch('last')]);
  const [ana, ben, cat] = machines as [Machine, Machine, Machine];
  try {
    await test.step('Ben and Cat join Ana', async () => {
      for (const [{ page }, name] of [[ana, 'Ana'], [ben, 'Ben'], [cat, 'Cat']] as const) {
        await button(page, 'Session').click();
        await button(page, 'Open Account settings').click();
        await page.getByRole('textbox', { name: 'Name' }).fill(name);
        await page.keyboard.press('Enter');
        await page.getByRole('radio', { name: 'Show', exact: true }).or(button(page, 'Show')).first().click();
      }
      await button(ana.page, 'Session').click();
      await button(ana.page, 'Start Session').click();
      await expect(button(ana.page, 'End Session')).toBeVisible();
      for (const { page } of [ben, cat]) {
        await button(page, 'Session').click();
        await button(page, 'Join Ana’s Session').click();
        await button(ana.page, 'Accept').click();
        await expect(button(page, 'Leave')).toBeVisible({ timeout: 20_000 });
        await page.keyboard.press('Escape');
      }
    });

    await test.step('Ben takes over from Ana, and his machine turns every connection away', async () => {
      await ben.app.evaluate(() => {
        const { Server } = process.getBuiltinModule('node:http');
        const { emit } = Server.prototype;
        Server.prototype.emit = function refuse(this: InstanceType<typeof Server>, event: string | symbol, ...values: unknown[]) {
          if (event !== 'upgrade') return Reflect.apply(emit, this, [event, ...values]) as boolean;
          (values[1] as { destroy(): void }).destroy();
          return true;
        } as typeof emit;
      });
      ana.app.process().kill('SIGKILL');
      await expect(ben.page.getByText('You are now hosting the session')).toBeVisible({ timeout: 20_000 });
      await button(ben.page, 'New playlist').click();
      await expect(playlists(ben.page)).toHaveCount(2);
    });

    await test.step('Cat is asked, told what is lost, and hosts', async () => {
      await expect(cat.page.getByText('Ben has not let this computer back in')).toBeVisible({ timeout: 45_000 });
      await button(cat.page, 'Open Session').click();
      await button(cat.page, 'Continue Without Ben').click();
      const confirm = cat.page.getByRole('alertdialog').or(cat.page.getByRole('dialog', { name: 'Continue without Ben?' })).last();
      await expect(confirm.getByText('Changes that only Ben made will not be in the session.', { exact: false })).toBeVisible();
      await confirm.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(button(cat.page, 'End Session')).toBeVisible({ timeout: 20_000 });
      await cat.page.keyboard.press('Escape');
    });

    await test.step('Ben follows, is told that his copy was kept, and finds it after leaving', async () => {
      await expect(ben.page.getByText(/^Your copy of .* was kept\. You can save it after you leave\.$/)).toBeVisible({ timeout: 30_000 });
      await expect(playlists(ben.page)).toHaveCount(1, { timeout: 20_000 });
      await expect(button(cat.page, 'Session, 2 operators')).toBeVisible();
      await button(cat.page, 'New playlist').click();
      await expect(playlists(ben.page)).toHaveCount(2, { timeout: 20_000 });
      await button(ben.page, 'Session, 2 operators').click();
      await button(ben.page, 'Leave').click();
      await expect(ben.page.getByRole('region', { name: 'Copy' }).or(ben.page.getByText('Copy', { exact: true })).first()).toBeVisible({ timeout: 20_000 });
    });
    expect([...ben.problems, ...cat.problems]).toEqual([]);
  } catch (error) {
    for (const { page, directory } of machines) await page.screenshot({ path: test.info().outputPath(`${path.basename(directory)}.png`) }).catch(() => undefined);
    throw error;
  } finally {
    await Promise.all(machines.map(async ({ app, directory }) => {
      await app.close().catch(() => undefined);
      await rm(directory, { force: true, recursive: true });
    }));
  }
});
