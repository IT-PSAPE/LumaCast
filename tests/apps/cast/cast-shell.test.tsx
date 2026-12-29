// @vitest-environment jsdom
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLayoutContent } from '../../../apps/cast/renderer/shell/app-layout-content';
import { StatusBar } from '../../../apps/cast/renderer/shell/status-bar';
import { loadPartsAhead } from '../../../apps/cast/renderer/utils/lazy-ahead';

const fixture = vi.hoisted(() => ({
  snapshot: null as object | null, loading: true, error: null as string | null, retry: vi.fn(),
  menu: vi.fn(), mounted: vi.fn(), unmounted: vi.fn(),
  status: { isRunningOperation: false, operationText: null as string | null, statusText: 'Ready', statusSeq: 1 },
  figures: {} as { recordingDroppedFrames?: number; bitrateKbps?: number; droppedFrames?: number; diskFreeBytes?: number; fps?: number; memoryBytes?: number; memoryEstimated?: boolean; cpuPercent?: number },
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
  useAgentChatActions: () => ({ setDraft: () => {}, open: () => {} }),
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
vi.mock('../../../apps/cast/renderer/features/observability', async () => ({
  useFrameProblems: (await import('../../../apps/cast/renderer/features/observability/frame-problems')).useFrameProblems,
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

  it('keeps the figures in place and shows missed frames only while they happen, behind an icon', () => {
    vi.useFakeTimers();
    try {
      fixture.figures = { bitrateKbps: 6000, droppedFrames: 0, cpuPercent: 64.2, memoryBytes: 1.6 * 1024 ** 3, diskFreeBytes: 301e9, fps: 18 };
      const ndi = (missedFrames: number) => ({ channel: { id: 'ndi', name: 'Lobby NDI' }, status: { kind: 'live', missedFrames } });
      const audience = { channel: { id: 'audience', name: 'Audience' }, status: { kind: 'live', missedFrames: 5 } };
      fixture.outputs = [{ ...audience, status: { kind: 'live', missedFrames: 0 } }, ndi(0)];
      const view = render(<StatusBar />);
      fixture.outputs = [audience, ndi(0)];
      const pass = (seconds: number) => { view.rerender(<StatusBar />); act(() => { vi.advanceTimersByTime(seconds * 1000); }); };
      const icon = () => screen.queryByRole('button', { name: 'Dropped frames' });
      pass(1);
      // A few late pictures are not worth a warning.
      expect(icon()).toBeNull();
      for (const text of ['6,000 kbps', 'CPU 64.2%', 'Memory 1.6 GB', '301 GB free', '18 FPS']) expect(screen.getByText(text)).toBeTruthy();
      expect(screen.queryByText(/missed|dropped/i)).toBeNull();

      fixture.outputs = [audience, ndi(29112)];
      pass(1);
      fireEvent.click(icon()!);
      const details = screen.getByRole('dialog', { name: 'Dropped frames' });
      const row = (name: string) => [...within(details).getByRole('row', { name: new RegExp(name) }).children].map((cell) => cell.textContent);
      expect(row('Lobby NDI')).toEqual(['Lobby NDI', '29,112']);
      expect(row('Audience')).toEqual(['Audience', '5']);
      expect(within(details).queryByRole('row', { name: /Stream/ })).toBeNull();
      fixture.figures = { ...fixture.figures, droppedFrames: 27 };
      pass(1);
      expect(row('Stream')).toEqual(['Stream', '27']);
      // While it reconnects there is no stream to count. Coming back is not another 27.
      const { droppedFrames: _, ...reconnecting } = fixture.figures;
      fixture.figures = reconnecting;
      pass(1);
      fixture.figures = { ...reconnecting, droppedFrames: 27 };
      pass(1);
      expect(row('Stream')).toEqual(['Stream', '0']);
      fixture.figures = reconnecting;

      // Recovered: the open details stay readable, then the icon goes with them.
      pass(62);
      expect(row('Lobby NDI')).toEqual(['Lobby NDI', '0']);
      fireEvent.keyDown(details, { key: 'Escape' });
      expect(icon()).toBeNull();
      // Started again: counted from nothing. What another part of a total leaves behind is not new either.
      fixture.outputs = [audience, ndi(300)];
      pass(1);
      expect(icon()).toBeNull();
      fixture.outputs = [audience, ndi(0)];
      pass(1);
      fixture.outputs = [audience, ndi(12)];
      pass(1);
      fireEvent.click(icon()!);
      expect(within(screen.getByRole('dialog', { name: 'Dropped frames' })).getByRole('row', { name: /Lobby NDI/ }).textContent).toBe('Lobby NDI12');
    } finally { vi.useRealTimers(); }
  });

  it('keeps a place for the frame rate while no video plays', () => {
    const view = render(<StatusBar />);
    expect(screen.getByText('– FPS')).toBeTruthy();
    fixture.figures = { fps: 0 };
    view.rerender(<StatusBar />);
    expect(screen.getByText('0 FPS')).toBeTruthy();
  });

  it('marks fallback memory estimates in the status bar', () => {
    fixture.figures = { memoryBytes: 512 * 1024 ** 2, memoryEstimated: true };
    render(<StatusBar />);
    expect(screen.getByText('Memory ≈512 MB').title).toContain('Estimated memory');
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
