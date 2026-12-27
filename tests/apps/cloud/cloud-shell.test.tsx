// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { OverlayStackProvider } from '@lumacast/ui';
import { suiteApp } from '@lumacast/suite';
import { App } from '../../../apps/cloud/renderer/App';
import { VersionsDialog } from '../../../apps/cloud/renderer/components/versions-dialog';
import { createMockApi } from '../../../apps/cloud/renderer/mock-api';
import type { CloudDesktopAPI, SelfUpdateState } from '../../../apps/cloud/shared/desktop-api';

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function renderShell() {
  render(<OverlayStackProvider><App /></OverlayStackProvider>);
  await screen.findByRole('heading', { name: 'Apps' });
}

function card(name: string): HTMLElement {
  return screen.getByRole('group', { name: new RegExp(`^${name}`) });
}

const statusBar = (): HTMLElement => screen.getByRole('contentinfo', { name: 'LumaCloud status' });

describe('LumaCloud shell', () => {
  it('lists LumaCast, Lumaflux and Recast, and no card for LumaCloud', async () => {
    await renderShell();
    const cards = within(screen.getByRole('group', { name: 'Apps' })).getAllByRole('group');
    expect(cards.map((element) => element.getAttribute('aria-label'))).toEqual(['LumaCast', 'Lumaflux', 'Recast']);
  });

  it('is one Apps screen with Activity and Settings opened as dialogs from the title bar', async () => {
    await renderShell();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByText('Updates')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const settings = await screen.findByRole('dialog', { name: 'Settings' });
    expect(within(settings).getByText('Install location')).toBeTruthy();
    expect(within(settings).getByText('Apps LumaCloud can manage')).toBeTruthy();
    fireEvent.keyDown(settings, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    const activity = await screen.findByRole('dialog', { name: 'Activity' });
    expect(within(activity).getByText('No activity yet')).toBeTruthy();
  });

  it('puts the state in each card button and leaves install paths off the cards', async () => {
    await renderShell();
    expect(within(card('LumaCast')).getByRole('button', { name: 'Update to 0.1.27' })).toBeTruthy();
    expect(within(card('Lumaflux')).getByRole('button', { name: 'Install' })).toBeTruthy();
    expect(screen.queryByText(/Applications\//)).toBeNull();
    expect(screen.queryByText(/Not released for/)).toBeNull();
  });

  it('marks an app without a release as Coming Soon and keeps it out of the selection', async () => {
    const api = createMockApi();
    const overview = await api.overview();
    const flux = overview.apps.find((state) => state.app === 'flux')!;
    Object.assign(flux, { status: 'not-installed', latest: null, releases: [] });
    vi.spyOn(api, 'overview').mockResolvedValue(overview);
    vi.stubGlobal('lumacloud', api);
    await renderShell();
    const comingSoon = within(card('Lumaflux')).getByRole('button', { name: 'Coming Soon' }) as HTMLButtonElement;
    expect(comingSoon.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(within(card('Lumaflux')).getByRole('checkbox').getAttribute('aria-disabled')).toBe('true');
  });

  it('launches an installed app without a catalog result through the normal permission flow', async () => {
    const api = createMockApi();
    const overview = await api.overview();
    const cast = overview.apps.find((state) => state.app === 'cast')!;
    Object.assign(cast, { status: 'unknown', latest: null, releases: [] });
    vi.spyOn(api, 'overview').mockResolvedValue(overview);
    const open = vi.spyOn(api, 'open');
    const refresh = vi.spyOn(api, 'refresh');
    vi.stubGlobal('lumacloud', api);
    await renderShell();
    fireEvent.click(within(card('LumaCast')).getByRole('button', { name: 'Open Application' }));
    const permission = await screen.findByRole('dialog', { name: 'Allow LumaCloud to manage LumaCast?' });
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(within(permission).getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith('cast'));
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  it('shows checkboxes only in select mode', async () => {
    await renderShell();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.getByText('No apps selected')).toBeTruthy();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(within(card('LumaCast')).queryByRole('button', { name: /More actions/ })).toBeNull();

    fireEvent.click(within(card('LumaCast')).getByText('Presentation and NDI output'));
    expect(screen.getByText('1 app selected')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Install and Update' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.keyDown(card('LumaCast'), { key: 'a', ctrlKey: true });
    expect(screen.getByText('3 apps selected')).toBeTruthy();

    fireEvent.keyDown(card('LumaCast'), { key: 'Escape' });
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByText(/Last checked/)).toBeTruthy();
  });

  it('shows connection, CPU and memory in the status bar', async () => {
    await renderShell();
    const status = statusBar();
    expect(within(status).getByText('LumaCloud 0.1.0')).toBeTruthy();
    expect(within(status).getByText('Up to date')).toBeTruthy();
    expect(within(status).getByText('Online')).toBeTruthy();
    await within(status).findByText('CPU 4%');
    expect(within(status).getByText('Memory 1.1 GB')).toBeTruthy();
  });

  it('requires a fresh choice to delete app data after cancelling an uninstall', async () => {
    await renderShell();
    const openRemoval = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'More actions for LumaCast' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Uninstall…' }));
      const dialog = await screen.findByRole('alertdialog', { name: /Remove LumaCast/ });
      return within(dialog).getByRole('checkbox', { name: 'Also delete its data' });
    };
    const checkbox = await openRemoval();
    fireEvent.click(checkbox);
    await waitFor(() => expect(checkbox.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect((await openRemoval()).getAttribute('aria-checked')).toBe('false');
  });

  it('has a menu button in the title bar on Windows, and none on macOS', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    await renderShell();
    expect(screen.getByRole('button', { name: 'Application menu' }).closest('header')?.dataset.platform).toBe('win32');
    cleanup();
    platform.mockReturnValue('MacIntel');
    await renderShell();
    expect(screen.queryByRole('button', { name: 'Application menu' })).toBeNull();
  });
});

describe("LumaCloud's own version and update, in the status bar", () => {
  async function renderSelfUpdate(selfUpdate: Partial<SelfUpdateState>) {
    const api = createMockApi();
    const overview = await api.overview();
    Object.assign(overview.selfUpdate, selfUpdate);
    vi.spyOn(api, 'overview').mockResolvedValue(overview);
    const calls = {
      check: vi.spyOn(api, 'checkForSelfUpdate').mockResolvedValue(overview.selfUpdate),
      download: vi.spyOn(api, 'downloadSelfUpdate').mockResolvedValue(),
      restart: vi.spyOn(api, 'installSelfUpdate').mockResolvedValue(),
    };
    vi.stubGlobal('lumacloud', api);
    await renderShell();
    return calls;
  }

  it.each([
    ['idle', 'Check for Updates', 'check'],
    ['available', 'Download Update', 'download'],
    ['ready', 'Restart to Update', 'restart'],
  ] as const)('offers one button when %s: %s', async (status, name, call) => {
    const calls = await renderSelfUpdate({ status, availableVersion: status === 'idle' ? null : '0.4.0' });
    fireEvent.click(within(statusBar()).getByRole('button', { name }));
    for (const [id, spy] of Object.entries(calls)) expect(spy).toHaveBeenCalledTimes(id === call ? 1 : 0);
  });

  it.each([
    [{ status: 'checking' }, 'Checking…'],
    [{ status: 'up-to-date' }, 'Up to date'],
    [{ status: 'downloading', percent: 42 }, 'Downloading update 42%'],
    [{ status: 'unavailable' }, 'Development build'],
  ] as const)('is plain text when there is nothing to do: %o', async (selfUpdate, text) => {
    await renderSelfUpdate(selfUpdate);
    expect(within(statusBar()).getByText(text)).toBeTruthy();
    expect(within(statusBar()).getAllByRole('button').map((button) => button.textContent)).toEqual(['LumaCloud 0.1.0']);
  });

  it('cannot download while offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await renderSelfUpdate({ status: 'available', availableVersion: '0.4.0' });
    expect((within(statusBar()).getByRole('button', { name: 'Download Update' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens its versions and release notes, without an install button', async () => {
    await renderShell();
    fireEvent.click(within(statusBar()).getByRole('button', { name: 'LumaCloud 0.1.0' }));
    const dialog = await screen.findByRole('dialog', { name: 'LumaCloud versions' });
    await within(dialog).findByText('Installed');
    expect(within(dialog).queryByRole('button', { name: /Install|Update/ })).toBeNull();
  });
});

describe('Versions dialog', () => {
  function renderDialog(api: CloudDesktopAPI, installedVersion: string | null = '0.1.26') {
    render(
      <OverlayStackProvider>
        <VersionsDialog
          open
          descriptor={suiteApp('cast')}
          installedVersion={installedVersion}
          knownReleases={[]}
          api={api}
          onClose={() => {}}
          onSelectVersion={() => {}}
        />
      </OverlayStackProvider>,
    );
  }

  it('lists every version with its fetched notes as plain text', async () => {
    renderDialog(createMockApi());
    const dialog = await screen.findByRole('dialog', { name: 'LumaCast versions' });
    await within(dialog).findByText('Renaming a slide keeps keyboard focus on it');
    expect(within(dialog).getByText("What's new")).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Update' })).toBeTruthy();
    expect(within(dialog).getByText('Installed')).toBeTruthy();
    expect(within(dialog).getAllByRole('button', { name: 'Install This Version' })).toHaveLength(2);
  });

  it('says when notes could not be loaded and retries', async () => {
    const api = createMockApi();
    let calls = 0;
    const flaky: CloudDesktopAPI = {
      ...api,
      releases: async (app) => {
        calls += 1;
        if (calls === 1) throw new Error('offline');
        return api.releases(app);
      },
    };
    renderDialog(flaky);
    const dialog = await screen.findByRole('dialog', { name: 'LumaCast versions' });
    await within(dialog).findByText("Couldn't load release notes.");
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' })); });
    await within(dialog).findByText('Renaming a slide keeps keyboard focus on it');
    expect(within(dialog).queryByText("Couldn't load release notes.")).toBeNull();
  });
});
