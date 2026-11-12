import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({
  status: { isRunningOperation: false, operationText: undefined as string | undefined, statusText: 'Ready', statusSeq: 0 },
  statuses: { audience: { kind: 'ready' }, stage: { kind: 'ready' } } as Record<'audience' | 'stage', { kind: string; reason?: string; message?: string | null }>,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useStatusBarState: () => state.status,
  useNdiOutputStatus: () => state.statuses,
}));
vi.mock('../../../../../../apps/cast/renderer/features/agent/chat/agent-chat-trigger', () => ({
  AgentChatTrigger: () => <button type="button">Assistant</button>,
}));

import { StatusBar } from '../../../../../../apps/cast/renderer/shell/status-bar';

const dotOf = (label: string) => screen.getByText(label).querySelector('span[aria-hidden="true"]');

describe('cast StatusBar', () => {
  beforeEach(() => {
    state.status = { isRunningOperation: false, operationText: undefined, statusText: 'Ready', statusSeq: 0 };
    state.statuses = { audience: { kind: 'ready' }, stage: { kind: 'ready' } };
  });

  it('is the package status bar landmark and keeps data-ui-region', () => {
    render(<StatusBar />);
    const bar = document.querySelector('[data-ui-region="status-bar"]');
    expect(bar?.tagName).toBe('FOOTER');
    expect(screen.getByRole('contentinfo', { name: 'Status' })).toBe(bar);
    expect(screen.getByText('Ready')).not.toBeNull();
    expect(screen.getByText('Assistant')).not.toBeNull();
  });

  it('shows ready labels and green dots when outputs are on with no receiver', () => {
    render(<StatusBar />);
    // Tally contract: red = on-air, green = ready. Idle is `success`, not
    // `neutral` — a neutral dot resolves to the tertiary surface colour, one
    // step from the bar's own bg-secondary, so it was invisible in the app.
    expect(dotOf('Audience ready')?.classList.contains('bg-success')).toBe(true);
    expect(dotOf('Stage ready')?.classList.contains('bg-success')).toBe(true);
  });

  it('turns each on-air dot red independently with its live label', () => {
    state.statuses = { audience: { kind: 'live' }, stage: { kind: 'ready' } };
    render(<StatusBar />);
    expect(dotOf('Audience live')?.classList.contains('bg-error')).toBe(true);
    expect(dotOf('Stage ready')?.classList.contains('bg-success')).toBe(true);
  });

  it('shows off and unavailable outputs with their own labels and tones', () => {
    state.statuses = {
      audience: { kind: 'unavailable', reason: 'runtime-missing', message: 'Unable to load NDI runtime' },
      stage: { kind: 'off' },
    };
    render(<StatusBar />);
    expect(dotOf('Audience unavailable')?.classList.contains('bg-warning')).toBe(true);
    expect(dotOf('Stage off')?.classList.contains('text-tertiary')).toBe(true);
    expect(screen.getByRole('status', { name: 'Output state' }).textContent).toBe('Audience unavailable. Stage off.');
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
});
