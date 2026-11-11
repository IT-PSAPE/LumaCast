import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../../../../apps/cloud/renderer/App';
import { createMockApi } from '../../../../apps/cloud/renderer/mock-api';
import type { CloudDesktopAPI, OperationSnapshot } from '../../../../apps/cloud/shared/desktop-api';

afterEach(() => {
  cleanup();
  delete window.lumacloud;
  vi.restoreAllMocks();
});

function op(overrides: Partial<OperationSnapshot> = {}): OperationSnapshot {
  return {
    id: 'op-1',
    app: 'cast',
    kind: 'install',
    version: '1.0.0',
    status: 'downloading',
    progress: { transferred: 0, total: 10, percent: 0, bytesPerSecond: null },
    error: null,
    errorCode: null,
    verification: null,
    startedAt: '2026-10-01T00:00:00.000Z',
    finishedAt: null,
    ...overrides,
  };
}

/** A mock bridge whose operation stream the test drives by hand. */
function drivenApi() {
  const api: CloudDesktopAPI = createMockApi();
  const listeners = new Set<(operation: OperationSnapshot) => void>();
  vi.spyOn(api, 'onOperation').mockImplementation((callback) => {
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
    };
  });
  const push = (operation: OperationSnapshot) => act(() => listeners.forEach((listener) => listener(operation)));
  window.lumacloud = api;
  return { api, push, listeners };
}

const card = (name: string) => screen.getByRole('group', { name });
const liveRegion = () =>
  screen.getAllByRole('status').find((element) => element.getAttribute('aria-live') === 'polite' && element.className.includes('sr-only'))!;

describe('failed operation recovery', () => {
  it('shows the failure on the card with Retry and Open logs, and retries the same version', async () => {
    const { api, push } = drivenApi();
    await api.grant('cast');
    const install = vi.spyOn(api, 'install').mockResolvedValue(op({ id: 'op-2', status: 'queued' }));
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });

    await push(op({ status: 'failed', error: 'Checksum mismatch', finishedAt: '2026-10-01T00:01:00.000Z' }));

    const alert = await within(card('LumaCast')).findByRole('alert');
    expect(alert).toHaveTextContent('Could not install LumaCast 1.0.0');
    expect(alert).toHaveTextContent('Checksum mismatch');
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(install).toHaveBeenCalledWith('cast', '1.0.0'));
  });

  it('opens the log folder from the failure', async () => {
    const { api, push } = drivenApi();
    const openLogs = vi.spyOn(api, 'openLogs').mockResolvedValue();
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    await push(op({ status: 'failed', error: 'boom', finishedAt: '2026-10-01T00:01:00.000Z' }));
    fireEvent.click(within(await within(card('LumaCast')).findByRole('alert')).getByRole('button', { name: 'Open logs' }));
    expect(openLogs).toHaveBeenCalledOnce();
  });

  it('tells the user to quit a running app, and the retry offered is for the same operation', async () => {
    const { api, push } = drivenApi();
    await api.grant('cast');
    const uninstall = vi.spyOn(api, 'uninstall').mockResolvedValue(op({ id: 'op-3', kind: 'uninstall', status: 'queued' }));
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    await push(
      op({
        kind: 'uninstall',
        status: 'failed',
        error: 'LumaCast is running. Quit it, then retry.',
        errorCode: 'app-running',
        removeUserData: true,
        finishedAt: '2026-10-01T00:01:00.000Z',
      }),
    );
    const alert = await within(card('LumaCast')).findByRole('alert');
    expect(alert).toHaveTextContent('Could not remove LumaCast');
    expect(alert).toHaveTextContent('Quit the app, then retry.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(uninstall).toHaveBeenCalledWith('cast', { removeUserData: true }));
  });

  it('dismisses a failure without hiding later ones', async () => {
    const { push } = drivenApi();
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    await push(op({ status: 'failed', error: 'first', finishedAt: '2026-10-01T00:01:00.000Z' }));
    const alert = await within(card('LumaCast')).findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(within(card('LumaCast')).queryByRole('alert')).not.toBeInTheDocument();
    await push(op({ id: 'op-9', startedAt: '2026-10-01T00:05:00.000Z', status: 'failed', error: 'second', finishedAt: '2026-10-01T00:06:00.000Z' }));
    expect(await within(card('LumaCast')).findByRole('alert')).toHaveTextContent('second');
  });

  it('shows the same recovery actions in Activity', async () => {
    const { push, api } = drivenApi();
    await api.grant('cast');
    vi.spyOn(api, 'install').mockResolvedValue(op({ id: 'op-2', status: 'queued' }));
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    await push(op({ status: 'failed', error: 'Disk full', finishedAt: '2026-10-01T00:01:00.000Z' }));
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not install LumaCast 1.0.0');
    expect(alert).toHaveTextContent('Disk full');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Open logs' })).toBeEnabled();
  });
});

describe('publisher verification in the UI', () => {
  it('flags a finished install whose publisher could not be verified', async () => {
    const { push } = drivenApi();
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    await push(
      op({
        status: 'done',
        finishedAt: '2026-10-01T00:01:00.000Z',
        verification: { trust: 'unverified', signer: null, message: 'Unverified publisher. The download is not code signed.' },
      }),
    );
    expect(await within(card('LumaCast')).findByText(/Unverified publisher/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(await screen.findByText('Unverified publisher')).toBeInTheDocument();
  });

  it('does not flag a verified install', async () => {
    const { push } = drivenApi();
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    await push(
      op({
        status: 'done',
        finishedAt: '2026-10-01T00:01:00.000Z',
        verification: { trust: 'verified', signer: 'TEAM000001', message: 'Verified publisher TEAM000001.' },
      }),
    );
    expect(within(card('LumaCast')).queryByText(/Unverified publisher/)).not.toBeInTheDocument();
  });
});

describe('operation announcements', () => {
  it('announces status transitions politely, not progress ticks, and not history', async () => {
    const { push } = drivenApi();
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    expect(liveRegion()).toHaveTextContent('');

    await push(op({ status: 'queued' }));
    await waitFor(() => expect(liveRegion()).toHaveTextContent('LumaCast install queued.'));
    await push(op({ status: 'downloading' }));
    await waitFor(() => expect(liveRegion()).toHaveTextContent('Downloading LumaCast 1.0.0.'));
    await push(op({ status: 'downloading', progress: { transferred: 5, total: 10, percent: 50, bytesPerSecond: 1 } }));
    expect(liveRegion()).toHaveTextContent('Downloading LumaCast 1.0.0.');
    await push(op({ status: 'done', finishedAt: '2026-10-01T00:01:00.000Z' }));
    await waitFor(() => expect(liveRegion()).toHaveTextContent('LumaCast install finished.'));
  });

  it('leaves a failure to its alert instead of repeating it in the live region', async () => {
    const { push } = drivenApi();
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    await push(op({ status: 'downloading' }));
    await push(op({ status: 'failed', error: 'boom', finishedAt: '2026-10-01T00:01:00.000Z' }));
    expect(liveRegion()).not.toHaveTextContent('failed');
    expect(await within(card('LumaCast')).findByRole('alert')).toHaveTextContent('boom');
  });

  it('does not announce operations that were already finished when the window opened', async () => {
    const api = createMockApi();
    vi.spyOn(api, 'operations').mockResolvedValue([op({ status: 'done', finishedAt: '2026-10-01T00:01:00.000Z' })]);
    window.lumacloud = api;
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    await act(async () => {});
    expect(liveRegion()).toHaveTextContent('');
  });
});

describe('offline state', () => {
  it('warns when the connection drops and refreshes when it returns', async () => {
    const { api } = drivenApi();
    const refresh = vi.spyOn(api, 'refresh');
    render(<App />);
    await screen.findByRole('group', { name: 'LumaCast' });
    expect(screen.queryByText("You're offline")).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    const banner = await screen.findByText("You're offline");
    expect(banner.closest('[role="status"]')).toHaveTextContent('Installs and updates need a connection');

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(screen.queryByText("You're offline")).not.toBeInTheDocument());
    expect(refresh).toHaveBeenCalled();
  });
});
