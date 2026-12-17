import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

const state = vi.hoisted(() => ({
  status: { isRunningOperation: false, operationText: undefined as string | undefined, statusText: 'Ready', statusSeq: 0 },
  statuses: { audience: { kind: 'ready' }, stage: { kind: 'ready' } } as Record<'audience' | 'stage', { kind: string; reason?: string; message?: string | null }>,
  figures: {} as Record<string, unknown>,
  summary: null as { text: string; tone: 'success' | 'warning' | 'error' } | null,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useStatusBarState: () => state.status,
  useNdiOutputStatus: () => state.statuses,
}));
vi.mock('../../../../../../apps/cast/renderer/features/observability', () => ({
  useStatusFigures: () => state.figures,
  useStreamSummary: () => state.summary,
}));

import { StatusBar } from '../../../../../../apps/cast/renderer/shell/status-bar';

describe('cast StatusBar', () => {
  beforeEach(() => {
    state.status = { isRunningOperation: false, operationText: undefined, statusText: 'Ready', statusSeq: 0 };
    state.statuses = { audience: { kind: 'ready' }, stage: { kind: 'ready' } };
    state.figures = {};
    state.summary = null;
  });

  it('is the package status bar landmark and keeps data-ui-region', () => {
    render(<StatusBar />);
    const bar = document.querySelector('[data-ui-region="status-bar"]');
    expect(bar?.tagName).toBe('FOOTER');
    expect(screen.getByRole('contentinfo', { name: 'Status' })).toBe(bar);
    expect(screen.getByText('Ready')).not.toBeNull();
  });

  it('no longer lists Audience, Stage or the Assistant as visible items', () => {
    state.statuses = { audience: { kind: 'live' }, stage: { kind: 'unavailable', message: 'x' } };
    render(<StatusBar />);
    const bar = screen.getByRole('contentinfo', { name: 'Status' });
    expect(within(bar).queryByRole('button')).toBeNull();
    const visible = Array.from(bar.querySelectorAll('span')).filter((node) => !node.closest('.sr-only') && !node.classList.contains('sr-only'));
    expect(visible.some((node) => /Audience|Stage|Assistant/.test(node.textContent ?? ''))).toBe(false);
  });

  it('shows the supplied figures in every mode, leaving out the unknown ones', () => {
    state.figures = { network: 'online', cpuPercent: 7, memoryBytes: 1.1 * 1024 ** 3, fps: 60 };
    render(<StatusBar />);
    for (const text of ['Online', 'CPU 7%', 'Memory 1.1 GB', '60 FPS']) expect(screen.getByText(text)).not.toBeNull();
    expect(screen.queryByText(/free|Dropped|kbps/)).toBeNull();
  });

  it('re-announces an identical status message by replacing its node when the sequence advances', () => {
    state.status = { ...state.status, statusText: 'All layers cleared', statusSeq: 1 } as typeof state.status;
    const view = render(<StatusBar />);
    const first = screen.getByText('All layers cleared');
    state.status = { ...state.status, statusSeq: 2 } as typeof state.status;
    view.rerender(<StatusBar />);
    const second = screen.getByText('All layers cleared');
    expect(second).not.toBe(first);
  });

  it('shows the operation text with a spinner while an operation runs', () => {
    state.status = { isRunningOperation: true, operationText: 'Exporting', statusText: 'Ready', statusSeq: 0 };
    render(<StatusBar />);
    expect(screen.getByText('Exporting')).not.toBeNull();
    expect(screen.queryByText('Ready')).toBeNull();
    expect(document.querySelector('[data-ui-region="status-bar"] [role="status"], [data-ui-region="status-bar"] svg, [data-ui-region="status-bar"] [class*="animate-spin"]')).not.toBeNull();
  });

  it('falls back to Processing... when the operation has no text', () => {
    state.status = { isRunningOperation: true, operationText: undefined, statusText: 'Ready', statusSeq: 0 };
    render(<StatusBar />);
    expect(screen.getByText('Processing...')).not.toBeNull();
  });

  it('announces status text and on-air state through polite live regions', () => {
    state.statuses = { audience: { kind: 'live' }, stage: { kind: 'ready' } };
    render(<StatusBar />);
    const status = screen.getByRole('status', { name: 'Status' });
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toBe('Ready');
    const output = screen.getByRole('status', { name: 'Output state' });
    expect(output.getAttribute('aria-live')).toBe('polite');
    expect(output.textContent).toBe('Audience live. Stage ready.');
  });

  describe("Stream's summary", () => {
    it('shows nothing when Stream is idle', () => {
      render(<StatusBar />);
      expect(document.querySelector('[data-stream-summary]')).toBeNull();
      expect(screen.getByText('Ready')).not.toBeNull();
    });

    it('takes the place of the idle status text in the start slot', () => {
      state.summary = { text: 'Live · stream healthy', tone: 'success' };
      render(<StatusBar />);
      const summary = screen.getByText('Live · stream healthy');
      expect(summary.closest('[data-stream-summary="success"]')).not.toBeNull();
      expect(summary.closest('[role="status"]')).not.toBeNull();
      expect(screen.queryByText('Ready')).toBeNull();
    });

    it('keeps an operator-facing status message next to it', () => {
      state.summary = { text: 'Stream failed', tone: 'error' };
      state.status = { ...state.status, statusText: 'All layers cleared' } as typeof state.status;
      render(<StatusBar />);
      expect(screen.getByText('Stream failed').closest('[data-stream-summary="error"]')).not.toBeNull();
      expect(screen.getByText('All layers cleared')).not.toBeNull();
    });

    it('never reads as Audience or Stage output state', () => {
      state.summary = { text: 'Recording', tone: 'success' };
      render(<StatusBar />);
      const bar = screen.getByRole('contentinfo', { name: 'Status' });
      const visible = Array.from(bar.querySelectorAll('span')).filter((node) => !node.closest('.sr-only'));
      expect(visible.some((node) => /Audience live|Stage ready/.test(node.textContent ?? ''))).toBe(false);
    });
  });
});
