import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LogViewerSection } from '../../../../../../apps/cast/renderer/features/observability/log-viewer-section';
import { setCastErrorReporter } from '../../../../../../apps/cast/renderer/runtime/cast-gateway';

const sessions = [
  { path: '/logs/old.log', fileName: 'old.log', sizeBytes: 100, modifiedAtMs: 1, isCurrent: false },
  { path: '/logs/now.log', fileName: 'now.log', sizeBytes: 2048, modifiedAtMs: 2, isCurrent: true },
];

const api = {
  obsListLogSessions: vi.fn(),
  obsReadLogSession: vi.fn(),
  obsOpenLogFolder: vi.fn(),
  writeClipboardText: vi.fn(),
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  api.obsListLogSessions.mockResolvedValue(sessions);
  api.obsReadLogSession.mockResolvedValue({ totalBytes: 10, nextOffset: 10, lines: ['2026 INFO started', '2026 WARN slow', '2026 ERROR boom'] });
  api.obsOpenLogFolder.mockResolvedValue(undefined);
  api.writeClipboardText.mockResolvedValue(undefined);
  (window as unknown as { castApi: unknown }).castApi = api;
});

afterEach(() => {
  cleanup();
  setCastErrorReporter(null);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  delete (window as unknown as { castApi?: unknown }).castApi;
});

describe('LogViewerSection', () => {
  it('lists sessions, selects the current one and loads its tail', async () => {
    render(<LogViewerSection />);
    await waitFor(() => expect(api.obsReadLogSession).toHaveBeenCalledWith('/logs/now.log', -1, 2000));
    expect(await screen.findByText(/INFO started/)).toBeTruthy();
    expect(screen.getByText('old.log')).toBeTruthy();
  });

  it('shows an empty state when there are no sessions', async () => {
    api.obsListLogSessions.mockResolvedValue([]);
    render(<LogViewerSection />);
    expect(await screen.findByText('No log sessions found.')).toBeTruthy();
  });

  it('loads another session when it is chosen', async () => {
    render(<LogViewerSection />);
    await screen.findByText(/INFO started/);
    fireEvent.click(screen.getByText('old.log'));
    await waitFor(() => expect(api.obsReadLogSession).toHaveBeenCalledWith('/logs/old.log', -1, 2000));
  });

  it('copies the selected path and opens the folder through the gateway', async () => {
    render(<LogViewerSection />);
    await screen.findByText(/INFO started/);
    fireEvent.click(screen.getByRole('button', { name: 'Copy path' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));
    await waitFor(() => expect(api.writeClipboardText).toHaveBeenCalledWith('/logs/now.log'));
    expect(api.obsOpenLogFolder).toHaveBeenCalledTimes(1);
  });

  it('reports a failed folder open instead of leaving an unhandled rejection', async () => {
    api.obsOpenLogFolder.mockRejectedValue(new Error('no file manager'));
    const reporter = vi.fn();
    setCastErrorReporter(reporter);
    render(<LogViewerSection />);
    await screen.findByText(/INFO started/);
    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));
    await waitFor(() => expect(reporter).toHaveBeenCalledWith(expect.objectContaining({ label: 'Open log folder', message: 'no file manager' })));
  });
});
