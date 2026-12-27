// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OUTPUT_CHANNELS, type OutputChannel } from '../../../apps/cast/renderer/contexts/output-channels/output-channels';
import type { ShowPicture } from '../../../apps/cast/renderer/contexts/output-channels/show-feeds';
import { useOutputChannelsStore } from '../../../apps/cast/renderer/contexts/output-channels/output-channels-store';
import { OutputChannelsGate } from '../../../apps/cast/renderer/features/playback/output-channels-gate';

const bridge = vi.hoisted(() => ({
  recovery: vi.fn<() => Promise<{ recovered: boolean; liveState: null }>>(),
  switch: vi.fn<(name: string, enabled: boolean) => Promise<void>>(),
  state: { audience: false, stage: false, 'aux-1': false, 'aux-2': false } as Record<string, boolean>,
  list: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(), toast: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/runtime/recovery-info', () => ({ requestRecoveryInfo: bridge.recovery }));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({
  castApi: { listOutputDisplays: bridge.list, onOutputDisplaysChanged: bridge.subscribe },
}));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({
  useAppStore: { getState: () => ({ ndiOutputState: bridge.state, setNdiOutputEnabled: bridge.switch }) },
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useNdiOutputStatus: () => ({}) }));
vi.mock('@lumacast/ui', () => ({ useToast: () => ({ toast: bridge.toast }) }));
vi.mock('../../../apps/cast/renderer/features/playback/show-feed', () => ({
  ShowFeedOutput: ({ picture }: { picture: ShowPicture }) => <div data-testid={'feed-' + picture.id}>{picture.destination.kind}</div>,
}));

const screen: OutputChannel = { id: 'screen', name: 'Screen', input: 'show-program', hiddenLayers: [], destination: { kind: 'display', displayId: 'one', displayName: 'One' }, autoStart: true };
const stream: OutputChannel = { ...screen, id: 'stream', input: 'stream-program', destination: { kind: 'ndi', sender: 'aux-1' } };
const display = { id: 'one', name: 'One', width: 1920, height: 1080, hostsWorkbench: false };
const store = () => useOutputChannelsStore.getState();
beforeEach(() => {
  vi.clearAllMocks();
  bridge.state = { audience: false, stage: false, 'aux-1': false, 'aux-2': false };
  bridge.recovery.mockResolvedValue({ recovered: false, liveState: null });
  bridge.switch.mockReset().mockImplementation(async (name, enabled) => { bridge.state[name] = enabled; });
  bridge.list.mockResolvedValue([display]);
  bridge.subscribe.mockReturnValue(bridge.unsubscribe);
  useOutputChannelsStore.setState({ channels: [...DEFAULT_OUTPUT_CHANNELS, screen, stream], activeIds: new Set(), reports: {}, displays: [], launching: true, savedFeeds: [], wantedFeedIds: [] });
});
afterEach(cleanup);

describe('output gate recovery', () => {
  it('draws a feed only while a Stream source shows it', async () => {
    useOutputChannelsStore.setState({ channels: [...DEFAULT_OUTPUT_CHANNELS], savedFeeds: [{ id: 'lyrics', name: 'Lyrics', input: 'show-program', hiddenLayers: [] }] });
    const view = render(<OutputChannelsGate />);
    await waitFor(() => expect(store().launching).toBe(false));
    expect(view.queryByTestId('feed-show-stage')).toBeNull();
    act(() => store().setWantedFeedIds(['lyrics', 'show-stage', 'gone']));
    expect((await view.findByTestId('feed-show-stage')).textContent).toBe('stream');
    expect(view.getByTestId('feed-lyrics')).toBeTruthy();
    act(() => store().setWantedFeedIds([]));
    expect(view.queryByTestId('feed-lyrics')).toBeNull();
  });

  it('starts configured outputs once and updates displays on hotplug', async () => {
    const view = render(<OutputChannelsGate />);
    await waitFor(() => expect(store().launching).toBe(false));
    expect(await view.findByTestId('feed-screen')).toBeTruthy();
    expect(view.queryByTestId('feed-stream')).toBeNull();
    expect(store().activeIds.has('stream')).toBe(true);
    expect(store().displays).toEqual([display]);
    const onChanged = bridge.subscribe.mock.lastCall?.[0] as (displays: typeof display[]) => void;
    act(() => onChanged([]));
    expect(store().displays).toEqual([]);
    view.unmount();
    expect(bridge.unsubscribe).toHaveBeenCalledOnce();
  });

  it('leaves NDI off after recovery and reports an unconfirmed stop', async () => {
    bridge.recovery.mockResolvedValue({ recovered: true, liveState: null });
    bridge.state.audience = true;
    bridge.switch.mockRejectedValueOnce(new Error('host disconnected'));
    const view = render(<OutputChannelsGate />);
    await waitFor(() => expect(bridge.toast).toHaveBeenCalled());
    expect(bridge.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Check NDI outputs' }));
    expect(store().activeIds.size).toBe(0);
    expect(view.queryByTestId('feed-screen')).toBeNull();
  });

  it('confirms successful recovery and skips auto-start if recovery status fails', async () => {
    bridge.recovery.mockResolvedValueOnce({ recovered: true, liveState: null });
    const first = render(<OutputChannelsGate />);
    await waitFor(() => expect(bridge.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'NDI outputs were left off' })));
    first.unmount();
    useOutputChannelsStore.setState({ launching: true });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    bridge.recovery.mockRejectedValueOnce(new Error('unavailable'));
    render(<OutputChannelsGate />);
    await waitFor(() => expect(bridge.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Output auto-start skipped' })));
    expect(store().launching).toBe(false);
    expect(store().activeIds.size).toBe(0);
    log.mockRestore();
  });

  it('ignores a recovery result after unmount', async () => {
    let resolve!: (value: { recovered: boolean; liveState: null }) => void;
    bridge.recovery.mockReturnValue(new Promise((done) => { resolve = done; }));
    const view = render(<OutputChannelsGate />);
    view.unmount();
    await act(async () => { resolve({ recovered: false, liveState: null }); });
    expect(store().launching).toBe(true);
    expect(store().activeIds.size).toBe(0);
    expect(bridge.toast).not.toHaveBeenCalled();
  });
});
