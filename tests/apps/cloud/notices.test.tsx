// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { OverlayStackProvider } from '@lumacast/ui';
import { App } from '../../../apps/cloud/renderer/App';
import { createMockApi } from '../../../apps/cloud/renderer/mock-api';
import type { CloudDesktopAPI, OperationSnapshot, SelfUpdateState } from '../../../apps/cloud/shared/desktop-api';

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const ERROR = 'The LumaCast uninstaller did not finish.';

function operation(overrides: Partial<OperationSnapshot>): OperationSnapshot {
  return {
    id: 'op-1', app: 'cast', kind: 'uninstall', version: '0.1.26', status: 'failed',
    progress: { transferred: 0, total: null, percent: null, bytesPerSecond: null },
    error: ERROR, errorCode: null, verification: null,
    startedAt: '2026-12-20T10:00:00Z', finishedAt: '2026-12-20T10:01:00Z', ...overrides,
  };
}

const unsigned = operation({
  kind: 'update', status: 'done', error: null,
  verification: { trust: 'unverified', signer: null, message: 'Unverified publisher. The download is not code signed.' },
});

async function renderWith(options: { operations?: OperationSnapshot[]; granted?: boolean; selfUpdate?: Partial<SelfUpdateState>; api?: Partial<CloudDesktopAPI> }) {
  const api = createMockApi();
  if (options.granted) await api.grant('cast');
  const overview = await api.overview();
  Object.assign(overview.selfUpdate, options.selfUpdate);
  vi.spyOn(api, 'overview').mockResolvedValue(overview);
  const pushes: Array<(next: typeof overview) => void> = [];
  Object.assign(api, {
    operations: async () => options.operations ?? [],
    onOverview: (listener: (next: typeof overview) => void) => { pushes.push(listener); return () => {}; },
    ...options.api,
  });
  vi.stubGlobal('lumacloud', api);
  render(<OverlayStackProvider><App /></OverlayStackProvider>);
  await screen.findByRole('heading', { name: 'Apps' });
  return { api, overview, push: (next: typeof overview) => act(async () => { for (const listener of pushes) listener(next); }) };
}

const card = (name: string): HTMLElement => screen.getByRole('group', { name: new RegExp(`^${name}`) });
const tooltip = () => document.querySelector('[data-side]');
/** What a sighted person can read on the card without opening anything. */
const visibleText = (element: HTMLElement): string => {
  const copy = element.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.sr-only').forEach((node) => node.remove());
  return copy.textContent ?? '';
};

describe('a failed operation', () => {
  it('is an icon beside the button, with every detail in a tooltip on keyboard focus', async () => {
    await renderWith({ operations: [operation({})] });
    const icon = await within(card('LumaCast')).findByRole('button', { name: 'Error: Could not remove LumaCast' });
    expect(visibleText(card('LumaCast'))).not.toContain('Could not remove');
    expect(icon.parentElement).toBe(within(card('LumaCast')).getByRole('button', { name: 'Update to 0.1.27' }).parentElement);

    expect(tooltip()).toBeNull();
    act(() => icon.focus());
    await waitFor(() => expect(tooltip()?.textContent).toBe(`Could not remove LumaCast${ERROR}`));
    act(() => icon.blur());
    await waitFor(() => expect(tooltip()).toBeNull());
  });

  it('opens the same tooltip on hover, and is spoken once as an alert', async () => {
    await renderWith({ operations: [operation({})] });
    const icon = await screen.findByRole('button', { name: 'Error: Could not remove LumaCast' });
    fireEvent.mouseEnter(icon);
    fireEvent.mouseMove(icon);
    await waitFor(() => expect(tooltip()?.textContent).toContain(ERROR));
    expect(within(card('LumaCast')).getAllByRole('alert').map((node) => node.textContent)).toEqual([`Could not remove LumaCast. ${ERROR}`]);
  });

  it('offers Retry, Open Logs and Dismiss from the icon', async () => {
    const uninstall = vi.fn(async () => operation({ id: 'op-2', status: 'queued', error: null, finishedAt: null }));
    const openLogs = vi.fn(async () => {});
    await renderWith({ operations: [operation({ removeUserData: true })], granted: true, api: { uninstall, openLogs } });
    const choose = async (name: string) => {
      fireEvent.click(await screen.findByRole('button', { name: 'Error: Could not remove LumaCast' }));
      fireEvent.click(await screen.findByRole('menuitem', { name }));
    };
    await choose('Open Logs');
    expect(openLogs).toHaveBeenCalledOnce();
    await choose('Retry');
    await waitFor(() => expect(uninstall).toHaveBeenCalledExactlyOnceWith('cast', { removeUserData: true }));
    cleanup();
    await renderWith({ operations: [operation({})] });
    await choose('Dismiss');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Error:/ })).toBeNull());
  });

  it('goes away by itself once the app is gone', async () => {
    const { overview, push } = await renderWith({ operations: [operation({})] });
    await screen.findByRole('button', { name: 'Error: Could not remove LumaCast' });
    await push({ ...overview, apps: overview.apps.map((state) => (state.app === 'cast' ? { ...state, status: 'not-installed', installed: null } : state)) });
    expect(screen.queryByRole('button', { name: /^Error:/ })).toBeNull();
    expect(within(card('LumaCast')).getByRole('button', { name: 'Install' })).toBeTruthy();
  });

  it('keeps saying so when the app is gone but its data could not be deleted', async () => {
    const { overview, push } = await renderWith({ operations: [operation({ removeUserData: true, errorCode: 'user-data', error: 'EBUSY: LumaCast.sqlite is in use.' })] });
    await push({ ...overview, apps: overview.apps.map((state) => (state.app === 'cast' ? { ...state, status: 'not-installed', installed: null } : state)) });
    expect(screen.getByRole('button', { name: "Error: Could not delete LumaCast's data" })).toBeTruthy();
  });

  it('shows a request LumaCloud refused the same way', async () => {
    await renderWith({ granted: true, api: { install: async () => { throw new Error('No installer for this computer.'); } } });
    fireEvent.click(within(card('LumaCast')).getByRole('button', { name: 'Update to 0.1.27' }));
    const icon = await within(card('LumaCast')).findByRole('button', { name: /^Error: Could not install LumaCast/ });
    act(() => icon.focus());
    await waitFor(() => expect(tooltip()?.textContent).toContain('No installer for this computer.'));
    expect(visibleText(document.querySelector('main')!)).not.toContain('No installer for this computer.');
  });
});

describe('an app that is not signed', () => {
  it('is quiet information, not an error', async () => {
    await renderWith({ operations: [unsigned] });
    const icon = await within(card('LumaCast')).findByRole('button', { name: "Information: LumaCast isn't signed yet" });
    expect(visibleText(card('LumaCast'))).not.toMatch(/signed|publisher/i);
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => icon.focus());
    await waitFor(() => expect(tooltip()?.textContent).toContain('This is expected for now.'));
  });
});

describe("LumaCloud's own update", () => {
  const bar = () => within(screen.getByRole('contentinfo'));
  const choose = async (icon: string, name: string) => {
    fireEvent.click(bar().getByRole('button', { name: icon }));
    fireEvent.click(await screen.findByRole('menuitem', { name }));
  };

  it('reports a failed check beside its button, with Retry, Open Logs and Dismiss', async () => {
    const name = 'Error: Could not check for LumaCloud updates';
    const checkForSelfUpdate = vi.fn(async () => ({}) as SelfUpdateState);
    const openLogs = vi.fn(async () => { throw new Error('No such folder.'); });
    const { overview, push } = await renderWith({ selfUpdate: { status: 'error', error: 'net::ERR_TIMED_OUT\n at Request' }, api: { checkForSelfUpdate, openLogs } });
    const icon = bar().getByRole('button', { name });
    expect(icon.parentElement).toBe(bar().getByRole('button', { name: 'Check for Updates' }).parentElement);
    act(() => icon.focus());
    await waitFor(() => expect(tooltip()?.textContent).toBe('Could not check for LumaCloud updatesLumaCloud could not reach GitHub. Check the internet connection.'));

    await choose(name, 'Retry');
    expect(checkForSelfUpdate).toHaveBeenCalledOnce();
    await choose(name, 'Open Logs');
    await screen.findByText('Could not open the logs. No such folder.');
    await choose(name, 'Dismiss');
    await waitFor(() => expect(bar().queryByRole('button', { name })).toBeNull());

    // The same failure after another check is a new one.
    await push({ ...overview, selfUpdate: { ...overview.selfUpdate, status: 'checking' } });
    await push(overview);
    expect(bar().getByRole('button', { name })).toBeTruthy();
  });

  it('downloads again after a failed download', async () => {
    const downloadSelfUpdate = vi.fn(async () => { throw new Error('net::ERR_CONNECTION_RESET'); });
    await renderWith({ selfUpdate: { status: 'error', availableVersion: '0.4.0', error: 'net::ERR_CONNECTION_RESET' }, api: { downloadSelfUpdate } });
    await choose('Error: Could not update LumaCloud to 0.4.0', 'Retry');
    expect(downloadSelfUpdate).toHaveBeenCalledOnce();
  });

  it('is information, with the download page as its button, when macOS only refuses it for not being signed', async () => {
    const openReleaseNotes = vi.fn(async () => {});
    await renderWith({
      selfUpdate: { status: 'error', availableVersion: '0.4.0', error: 'Could not get code signature for running application' },
      api: { openReleaseNotes },
    });
    expect(bar().getByRole('button', { name: "Information: LumaCloud can't update itself yet" })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(bar().getByRole('button', { name: 'Open Download Page' }));
    expect(openReleaseNotes).toHaveBeenCalledExactlyOnceWith('cloud', '0.4.0');
  });
});

it('puts a failed refresh beside Refresh', async () => {
  await renderWith({ api: { refresh: async () => { throw new Error('GitHub did not answer.'); } } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  const icon = await screen.findByRole('button', { name: 'Error: Could not check for updates' });
  expect(icon.parentElement).toBe(screen.getByRole('button', { name: 'Refresh' }).parentElement);
  expect(visibleText(document.querySelector('main')!)).not.toContain('GitHub did not answer.');
  act(() => icon.focus());
  await waitFor(() => expect(tooltip()?.textContent).toBe('Could not check for updatesGitHub did not answer.'));
});
