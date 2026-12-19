// @vitest-environment jsdom
import { useEffect } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLayoutContent } from '../../../apps/cast/renderer/shell/app-layout-content';
import { StatusBar } from '../../../apps/cast/renderer/shell/status-bar';

const fixture = vi.hoisted(() => ({
  snapshot: null as object | null, loading: true, error: null as string | null, retry: vi.fn(),
  menu: vi.fn(), palette: vi.fn(), mounted: vi.fn(), unmounted: vi.fn(),
  status: { isRunningOperation: false, operationText: null as string | null, statusText: 'Ready', statusSeq: 1 },
  summary: null as { text: string; tone: string } | null,
  outputs: [{ channel: { name: 'Audience' }, status: { kind: 'off' } }] as object[],
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: fixture.snapshot, isLoadingSnapshot: fixture.loading, snapshotLoadError: fixture.error, retrySnapshotLoad: fixture.retry }),
  useStatusBarState: () => fixture.status,
}));
vi.mock('../../../apps/cast/renderer/application/output-shortcuts', () => ({ OutputShortcuts: () => null }));
vi.mock('../../../apps/cast/renderer/application/use-app-menu', () => ({ useAppMenu: () => fixture.menu() }));
vi.mock('../../../apps/cast/renderer/contexts/command-palette-context', () => ({ useCommandPalette: () => ({ open: fixture.palette }) }));
vi.mock('../../../apps/cast/renderer/features/agent', () => ({
  AgentChatTrigger: () => <span>Assistant</span>,
  useAgentChat: () => ({ actions: { setDraft: () => {}, open: () => {} } }),
}));
vi.mock('../../../apps/cast/renderer/features/items', () => ({ BundleTransferHost: () => null }));
vi.mock('../../../apps/cast/renderer/features/outputs', () => ({ OutputToggles: () => <span>Outputs</span> }));
vi.mock('../../../apps/cast/renderer/features/workbench', () => ({
  AppToolbar: ({ onOpenCommandPalette, outputs, assistant }: { onOpenCommandPalette: () => void; outputs: React.ReactNode; assistant: React.ReactNode }) =>
    <header><button onClick={onOpenCommandPalette}>Commands</button>{outputs}{assistant}</header>,
}));
vi.mock('../../../apps/cast/renderer/workbench-screen-router', () => ({
  WorkbenchScreenRouter: () => <div>Workbench</div>,
}));
vi.mock('../../../apps/cast/renderer/application/stream', () => ({
  StreamHost: () => {
    useEffect(() => { fixture.mounted(); return () => { fixture.unmounted(); }; }, []);
    return <div>Stream host</div>;
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/output-channels', () => ({ useOutputChannels: () => fixture.outputs }));
vi.mock('../../../apps/cast/renderer/features/observability', () => ({
  useStatusFigures: () => ({ network: 'online' }),
  useStreamSummary: () => fixture.summary,
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.snapshot = null;
  fixture.loading = true;
  fixture.error = null;
  fixture.status = { isRunningOperation: false, operationText: null, statusText: 'Ready', statusSeq: 1 };
  fixture.summary = null;
  fixture.outputs = [{ channel: { name: 'Audience' }, status: { kind: 'off' } }];
});
afterEach(cleanup);

describe('cast application shell', () => {
  it('shows startup recovery and mounts the workbench and stream host together after retry', () => {
    const view = render(<AppLayoutContent />);
    expect(screen.getByText('Loading LumaCast App')).toBeTruthy();
    expect(screen.getByLabelText('Output state').textContent).toBe('Audience off.');
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    expect(fixture.palette).toHaveBeenCalledOnce();
    fixture.error = 'Database unavailable';
    fixture.loading = false;
    view.rerender(<AppLayoutContent />);
    expect(screen.getByText('Database unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry startup' }));
    expect(fixture.retry).toHaveBeenCalledOnce();
    fixture.snapshot = {};
    view.rerender(<AppLayoutContent />);
    expect(screen.getByText('Workbench')).toBeTruthy();
    expect(screen.getByText('Stream host')).toBeTruthy();
    view.rerender(<AppLayoutContent />);
    expect(fixture.mounted).toHaveBeenCalledOnce();
    view.unmount();
    expect(fixture.unmounted).toHaveBeenCalledOnce();
    expect(fixture.menu).toHaveBeenCalled();
  });

  it('announces output state and replaces idle status with stream and operation updates', () => {
    const view = render(<StatusBar />);
    expect(screen.getByRole('status', { name: 'Status' }).textContent).toBe('Ready');
    fixture.summary = { text: 'Streaming', tone: 'success' };
    fixture.outputs = [{ channel: { name: 'Audience' }, status: { kind: 'live' } }, { channel: { name: 'Stage' }, status: { kind: 'ready' } }];
    view.rerender(<StatusBar />);
    expect(screen.getByText('Streaming')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Status' })).toBeNull();
    expect(screen.getByLabelText('Output state').textContent).toBe('Audience live. Stage ready.');
    fixture.status = { ...fixture.status, isRunningOperation: true, statusSeq: 2 };
    view.rerender(<StatusBar />);
    expect(screen.getByRole('status', { name: 'Status' }).textContent).toBe('Processing...');
    fixture.status = { ...fixture.status, operationText: 'Saving', statusSeq: 3 };
    view.rerender(<StatusBar />);
    expect(screen.getByRole('status', { name: 'Status' }).textContent).toBe('Saving');
    fixture.status = { ...fixture.status, isRunningOperation: false, statusText: 'Saved', statusSeq: 4 };
    view.rerender(<StatusBar />);
    expect(screen.getByRole('status', { name: 'Status' }).textContent).toBe('Saved');
  });
});
