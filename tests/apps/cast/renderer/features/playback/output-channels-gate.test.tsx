import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  recovery: vi.fn(),
  toast: vi.fn(),
  setEnabled: vi.fn(async (_name: string, _enabled: boolean) => undefined),
  state: { audience: false, stage: false, 'aux-1': false, 'aux-2': false } as Record<string, boolean>,
}));
vi.mock('@lumacast/ui', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('../../../../../../apps/cast/renderer/runtime/recovery-info', () => ({ requestRecoveryInfo: mocks.recovery }));
vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({ useNdiOutputStatus: () => ({}) }));
vi.mock('../../../../../../apps/cast/renderer/contexts/app-store', () => ({
  useAppStore: { getState: () => ({
    ndiOutputState: mocks.state,
    setNdiOutputEnabled: async (name: string, enabled: boolean) => {
      await mocks.setEnabled(name, enabled);
      mocks.state[name] = enabled;
    },
  }) },
}));

const { DEFAULT_OUTPUT_CHANNELS, useOutputChannelsStore } = await import(
  '../../../../../../apps/cast/renderer/contexts/output-channels'
);
const { OutputChannelsGate } = await import('../../../../../../apps/cast/renderer/features/playback/output-channels-gate');

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of Object.keys(mocks.state)) mocks.state[name] = false;
  useOutputChannelsStore.setState({
    channels: DEFAULT_OUTPUT_CHANNELS.map((channel) => ({ ...channel, autoStart: channel.id === 'audience' })),
    activeIds: new Set(), launching: true, reports: {}, streamFeeds: {},
  });
});
afterEach(cleanup);

describe('output launch after recovery', () => {
  it('starts configured outputs on a normal launch', async () => {
    mocks.recovery.mockResolvedValue({ recovered: false, liveState: null });
    render(<OutputChannelsGate />);
    await waitFor(() => expect(mocks.setEnabled).toHaveBeenCalledWith('audience', true));
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(useOutputChannelsStore.getState().launching).toBe(false);
  });

  it.each([true, false])('keeps native senders off after recovery when launching is %s', async (launching) => {
    useOutputChannelsStore.setState({ launching });
    mocks.recovery.mockResolvedValue({ recovered: true, liveState: null });
    render(<OutputChannelsGate />);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'NDI outputs were left off', duration: null,
    })));
    await waitFor(() => expect(mocks.setEnabled).toHaveBeenCalledTimes(2));
    expect(mocks.setEnabled.mock.calls).toEqual([['audience', false], ['stage', false]]);
    expect(useOutputChannelsStore.getState().launching).toBe(false);
  });

  it('skips auto-start when recovery status cannot be checked', async () => {
    mocks.recovery.mockRejectedValue(new Error('IPC unavailable'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<OutputChannelsGate />);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Output auto-start skipped' })));
    expect(mocks.setEnabled).not.toHaveBeenCalled();
    expect(useOutputChannelsStore.getState().launching).toBe(false);
    error.mockRestore();
  });

  it('asks the operator to check outputs when recovery cannot confirm a stop', async () => {
    mocks.recovery.mockResolvedValue({ recovered: true, liveState: null });
    mocks.setEnabled.mockRejectedValueOnce(new Error('main unavailable'));
    render(<OutputChannelsGate />);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Check NDI outputs' })));
    expect(mocks.setEnabled.mock.calls).toEqual([['audience', false], ['stage', false]]);
  });
});
