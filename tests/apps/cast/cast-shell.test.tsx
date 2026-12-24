// @vitest-environment jsdom
import { useEffect } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLayoutContent } from '../../../apps/cast/renderer/shell/app-layout-content';
import { StatusBar } from '../../../apps/cast/renderer/shell/status-bar';
import { loadPartsAhead } from '../../../apps/cast/renderer/utils/lazy-ahead';

const fixture = vi.hoisted(() => ({
  snapshot: null as object | null, loading: true, error: null as string | null, retry: vi.fn(),
  menu: vi.fn(), mounted: vi.fn(), unmounted: vi.fn(),
  status: { isRunningOperation: false, operationText: null as string | null, statusText: 'Ready', statusSeq: 1 },
  figures: {} as { repeatedFrames?: number; ndiMissedFrames?: number; captureMissedFrames?: number; bitrateKbps?: number; droppedFrames?: number; memoryBytes?: number; memoryEstimated?: boolean; cpuPercent?: number },
  summary: null as { text: string; tone: string } | null,
  outputs: [{ channel: { name: 'Audience' }, status: { kind: 'off' } }] as object[],
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: fixture.snapshot, isLoadingSnapshot: fixture.loading, snapshotLoadError: fixture.error, retrySnapshotLoad: fixture.retry }),
  useStatusBarState: () => fixture.status,
}));
vi.mock('../../../apps/cast/renderer/application/output-shortcuts', () => ({ OutputShortcuts: () => null }));
vi.mock('../../../apps/cast/renderer/application/use-app-menu', () => ({ useAppMenu: () => fixture.menu() }));
vi.mock('../../../apps/cast/renderer/features/playback', () => ({ StageMessageBar: () => <span>Message</span> }));
vi.mock('../../../apps/cast/renderer/utils/lazy-ahead', () => ({ lazyAhead: () => () => null, loadPartsAhead: vi.fn() }));
vi.mock('../../../apps/cast/renderer/features/agent', () => ({
  AgentChatTrigger: () => <button>Assistant</button>,
  useAgentChat: () => ({ actions: { setDraft: () => {}, open: () => {} } }),
}));
vi.mock('../../../apps/cast/renderer/features/items', () => ({ BundleTransferHost: () => null }));
vi.mock('../../../apps/cast/renderer/features/outputs', () => ({ OutputToggles: () => <span>Outputs</span> }));
vi.mock('../../../apps/cast/renderer/features/workbench', () => ({
  AppToolbar: ({ message, outputs }: { message: React.ReactNode; outputs: React.ReactNode }) => <header>{message}{outputs}</header>,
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
  useStatusFigures: () => ({ network: 'online', ...fixture.figures }),
  useStreamSummary: () => fixture.summary,
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.snapshot = null;
  fixture.loading = true;
  fixture.error = null;
  fixture.status = { isRunningOperation: false, operationText: null, statusText: 'Ready', statusSeq: 1 };
  fixture.summary = null;
  fixture.figures = {};
  fixture.outputs = [{ channel: { name: 'Audience' }, status: { kind: 'off' } }];
});
afterEach(cleanup);

describe('cast application shell', () => {
  it('shows startup recovery and mounts the workbench and stream host together after retry', () => {
    const view = render(<AppLayoutContent />);
    expect(screen.getByText('Loading LumaCast App')).toBeTruthy();
    expect(screen.getByLabelText('Output state').textContent).toBe('Audience off.');
    expect(screen.getByRole('banner').textContent).toBe('MessageOutputs');
    fixture.error = 'Database unavailable';
    fixture.loading = false;
    view.rerender(<AppLayoutContent />);
    expect(screen.getByText('Database unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry startup' }));
    expect(fixture.retry).toHaveBeenCalledOnce();
    expect(loadPartsAhead).not.toHaveBeenCalled();
    fixture.snapshot = {};
    view.rerender(<AppLayoutContent />);
    expect(loadPartsAhead).toHaveBeenCalledOnce();
    expect(screen.getByText('Workbench')).toBeTruthy();
    expect(screen.getByText('Stream host')).toBeTruthy();
    view.rerender(<AppLayoutContent />);
    expect(fixture.mounted).toHaveBeenCalledOnce();
    view.unmount();
    expect(fixture.unmounted).toHaveBeenCalledOnce();
    expect(fixture.menu).toHaveBeenCalled();
  });

  it('keeps the assistant button last in the status bar, before and after a project loads', () => {
    const view = render(<AppLayoutContent />);
    const isLast = () => {
      const button = screen.getByRole('button', { name: 'Assistant' });
      expect(screen.getByRole('contentinfo').contains(button)).toBe(true);
      expect([...screen.getByRole('contentinfo').querySelectorAll('button')].at(-1)).toBe(button);
    };
    isLast();
    fixture.snapshot = {};
    fixture.loading = false;
    view.rerender(<AppLayoutContent />);
    isLast();
  });

  it('separates display and NDI misses from frames repeated by the encoder', () => {
    fixture.figures = { repeatedFrames: 8, ndiMissedFrames: 3 };
    fixture.outputs = [{ channel: { name: 'Audience' }, status: { kind: 'live', missedFrames: 2 } }];
    const view = render(<StatusBar />);
    expect(screen.getByTitle('Audience missed 2 display frames').textContent).toBe('Display missed 2');
    expect(screen.getByText('NDI missed 3')).toBeTruthy();
    expect(screen.getByText('Repeated 8')).toBeTruthy();
    fixture.figures = {};
    fixture.outputs = [];
    view.rerender(<StatusBar />);
    expect(screen.queryByText(/missed|Repeated/)).toBeNull();
  });

  it('exposes frame warnings and system figures in the status disclosure', () => {
    fixture.figures = { bitrateKbps: 6000, droppedFrames: 12, cpuPercent: 64.2, memoryBytes: 741.1 * 1024 ** 2, ndiMissedFrames: 3, captureMissedFrames: 6, repeatedFrames: 4 };
    fixture.outputs = [{ channel: { id: 'audience', name: 'Audience' }, status: { kind: 'live', missedFrames: 2 } }];
    render(<StatusBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Frame warnings' }));
    const details = screen.getByRole('dialog', { name: 'Status details' });
    expect(within(details).getByText('Audience missed 2 display frames')).toBeTruthy();
    expect(within(details).getByText('NDI missed 3')).toBeTruthy();
    expect(within(details).getByText('Capture missed 6')).toBeTruthy();
    expect(within(details).getByText('Repeated 4')).toBeTruthy();
    expect(within(details).getByText('Dropped 12')).toBeTruthy();
    expect(within(details).getByText('CPU 64.2%')).toBeTruthy();
    expect(within(details).getByText('Memory 741.1 MB')).toBeTruthy();
  });

  it('marks fallback memory estimates in the status bar', () => {
    fixture.figures = { memoryBytes: 512 * 1024 ** 2, memoryEstimated: true };
    render(<StatusBar />);
    expect(screen.getByText('Memory ≈512 MB').title).toContain('Estimated memory');
  });

  it('shortens large inline counters while keeping exact values in the disclosure', () => {
    fixture.figures = { ndiMissedFrames: 1200000, captureMissedFrames: 2500000 };
    render(<StatusBar />);
    expect(screen.getByText('NDI missed 1.2M')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Frame warnings' }));
    const details = screen.getByRole('dialog', { name: 'Status details' });
    expect(within(details).getByText('NDI missed 1200000')).toBeTruthy();
    expect(within(details).getByText('Capture missed 2500000')).toBeTruthy();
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
