// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  workbench: {
    state: { workbenchMode: 'show', settingsTab: 'appearance' },
    actions: { setSettingsTab: vi.fn(), setWorkbenchMode: vi.fn() },
    overlayStack: { stack: [] as string[] },
  },
  studio: { ready: true, loadingError: null as string | null, retryLoad: vi.fn() },
  context: { features: {
    workspace: { sceneEdit: null as object | null },
    ndi: { sending: false, missedFrames: 0 },
    streaming: { outputStatuses: {} as Record<string, { state: string; repeatedFrames?: number }>, streamStatus: { state: 'stopped' }, streamHealth: {} as Record<string, { stalled: boolean; backpressure: boolean }> },
    recording: { recordingStartedAt: null as number | null, recordingPausedAt: null as number | null, recordingFinalizing: false },
    replayBuffer: { replayBufferStartedAt: null as number | null },
  } },
  figures: { captureMissedFrames: undefined as number | undefined, bitrateKbps: null as number | null, droppedFrames: null as number | null,
    droppedPercent: null as number | null, diskFreeBytes: null as number | null },
  visibility: { shown: ['recording'] },
  provider: vi.fn(), shortcuts: vi.fn(), figuresPublished: vi.fn(), summaryPublished: vi.fn(),
  outputFailure: vi.fn(), outputMounted: vi.fn(), outputUnmounted: vi.fn(),
}));

vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({ useWorkbench: () => fixture.workbench }));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useNdi: () => ({}), useNdiOutputStatus: () => ({}) }));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({ useAppStore: { getState: () => ({}) } }));
vi.mock('../../../apps/cast/renderer/features/observability', () => ({
  publishStreamFigures: fixture.figuresPublished, publishStreamSummary: fixture.summaryPublished,
}));
vi.mock('@lumacast/stream-studio', async () => {
  const { createElement } = await import('react');
  return {
    CHANNEL_KINDS: ['youtube', 'zoom', 'recording', 'ndi', 'replay', 'custom'],
    useChannelVisibility: () => fixture.visibility,
    useStreamStudio: () => fixture.studio,
    useWorkbenchContext: () => fixture.context,
    useStreamFigures: () => fixture.figures,
    useStreamShortcuts: fixture.shortcuts,
    StreamStudioProvider: ({ children, ...props }: { children: React.ReactNode }) => {
      fixture.provider(props);
      return createElement('div', { 'data-testid': 'studio-provider' }, children);
    },
    StudioControl: () => null,
    StreamSettingsPage: ({ page }: { page: string }) => createElement('div', null, 'Settings page: ' + page),
  };
});
vi.mock('../../../apps/cast/renderer/screens/stream/page', async () => {
  const { createElement } = await import('react');
  return { StreamScreen: ({ onOpenSettings }: { onOpenSettings: (page: string) => void }) =>
    createElement('button', { onClick: () => onOpenSettings('audio') }, 'Open audio settings') };
});
vi.mock('../../../apps/cast/renderer/application/stream/stream-outputs', async () => {
  const { createElement, useEffect } = await import('react');
  return {
    useCastFeeds: () => [],
    StreamOutputsFailure: ({ message }: { message: string }) => { fixture.outputFailure(message); return null; },
    StreamOutputs: () => {
      useEffect(() => { fixture.outputMounted(); return () => { fixture.outputUnmounted(); }; }, []);
      return createElement('span', { 'data-testid': 'outputs' });
    },
  };
});

import { StreamHost } from '../../../apps/cast/renderer/application/stream/stream-host';
import { StreamBoundary } from '../../../apps/cast/renderer/application/stream/stream-boundary';
import { useStreamRuntimeStart } from '../../../apps/cast/renderer/application/stream/use-stream-runtime-start';
import { StreamSettingsOutlet, streamSettingsPageFor, streamSettingsTabFor, STREAM_SETTINGS_ENTRIES } from '../../../apps/cast/renderer/features/stream-settings';
import { useOutputChannelsStore } from '../../../apps/cast/renderer/contexts/output-channels/output-channels-store';

function host() {
  return <><StreamSettingsOutlet /><StreamHost /></>;
}

beforeEach(() => {
  vi.clearAllMocks();
  fixture.workbench.state = { workbenchMode: 'show', settingsTab: 'appearance' };
  fixture.workbench.overlayStack.stack = [];
  fixture.studio.ready = true;
  fixture.studio.loadingError = null;
  fixture.context.features.streaming = { outputStatuses: {}, streamStatus: { state: 'stopped' }, streamHealth: {} };
  fixture.context.features.ndi = { sending: false, missedFrames: 0 };
  fixture.context.features.recording = { recordingStartedAt: null, recordingPausedAt: null, recordingFinalizing: false };
  fixture.context.features.replayBuffer.replayBufferStartedAt = null;
  fixture.figures = { captureMissedFrames: undefined, bitrateKbps: null, droppedFrames: null, droppedPercent: null, diskFreeBytes: null };
  useOutputChannelsStore.setState({ channels: [], activeIds: new Set(), reports: {} });
});
afterEach(() => { cleanup(); Reflect.deleteProperty(window, 'castApi'); });

describe('embedded Stream runtime', () => {
  it('starts lazily, retries failure, keeps outputs alive across modes, and routes settings', async () => {
    const startStreamRuntime = vi.fn().mockRejectedValueOnce(new Error('permission denied')).mockResolvedValueOnce(undefined);
    Reflect.set(window, 'castApi', { startStreamRuntime });
    const view = render(host());
    expect(startStreamRuntime).not.toHaveBeenCalled();
    fixture.workbench.state.workbenchMode = 'stream';
    view.rerender(host());
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'permission denied');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Open audio settings')).toBeTruthy();
    expect(startStreamRuntime).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(fixture.outputMounted).toHaveBeenCalledOnce());
    expect(fixture.shortcuts).toHaveBeenLastCalledWith({ enabled: true });
    const suppression = () => (fixture.provider.mock.calls.at(-1)?.[0] as {
      suppressOutputErrorNotification: (id: string) => boolean;
    }).suppressOutputErrorNotification;
    expect(suppression()('recording')).toBe(true);
    expect(suppression()('youtube')).toBe(false);
    expect(suppression()('other-output')).toBe(false);
    fireEvent.click(screen.getByText('Open audio settings'));
    expect(fixture.workbench.actions.setSettingsTab).toHaveBeenCalledWith('stream-audio');
    expect(fixture.workbench.actions.setWorkbenchMode).toHaveBeenCalledWith('settings');
    fixture.workbench.state = { workbenchMode: 'settings', settingsTab: 'stream-audio' };
    view.rerender(host());
    const outlet = document.querySelector('[data-stream-settings-outlet]')!;
    expect(outlet.textContent).toBe('Settings page: audio');
    expect(fixture.shortcuts).toHaveBeenLastCalledWith({ enabled: false });
    expect(suppression()('recording')).toBe(false);
    fixture.workbench.state = { workbenchMode: 'show', settingsTab: 'appearance' };
    view.rerender(host());
    expect(outlet.textContent).toBe('');
    expect(screen.queryByText('Open audio settings')).toBeNull();
    expect(fixture.outputMounted).toHaveBeenCalledOnce();
    expect(fixture.outputUnmounted).not.toHaveBeenCalled();
    view.unmount();
    expect(fixture.outputUnmounted).toHaveBeenCalledOnce();
    expect(fixture.figuresPublished).toHaveBeenLastCalledWith(null);
    expect(fixture.summaryPublished).toHaveBeenLastCalledWith(null);
  });

  it('starts for an active output off-screen and reports unavailable desktop startup', async () => {
    useOutputChannelsStore.setState({
      channels: [{ id: 'feed', name: 'Feed', input: 'stream-program', hiddenLayers: [], destination: { kind: 'display', displayId: null, displayName: null }, autoStart: false }],
      activeIds: new Set(['feed']),
    });
    render(host());
    await waitFor(() => expect(fixture.outputFailure).toHaveBeenCalledWith('Stream needs the desktop app.'));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('shows settings load failures and retries, with shortcuts disabled while an overlay is open', async () => {
    Reflect.set(window, 'castApi', { startStreamRuntime: async () => undefined });
    fixture.workbench.state = { workbenchMode: 'settings', settingsTab: 'stream-recording' };
    fixture.workbench.overlayStack.stack = ['dialog'];
    fixture.studio.ready = false;
    fixture.studio.loadingError = 'Unable to load settings';
    const view = render(host());
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Unable to load settings');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fixture.studio.retryLoad).toHaveBeenCalledOnce();
    expect(fixture.shortcuts).not.toHaveBeenCalled();
    fixture.studio.ready = true;
    fixture.studio.loadingError = null;
    view.rerender(host());
    expect(screen.getByText('Settings page: recording')).toBeTruthy();
    expect(fixture.shortcuts).toHaveBeenLastCalledWith({ enabled: false });
  });

  it('keeps the source shortcuts on in the scene editor, but not under a dialog over it', async () => {
    Reflect.set(window, 'castApi', { startStreamRuntime: async () => undefined });
    fixture.workbench.state.workbenchMode = 'stream';
    fixture.context.features.workspace.sceneEdit = {};
    fixture.workbench.overlayStack.stack = ['editor'];
    const view = render(host());
    await waitFor(() => expect(fixture.shortcuts).toHaveBeenLastCalledWith({ enabled: true }));
    fixture.workbench.overlayStack.stack = ['editor', 'confirm'];
    view.rerender(host());
    expect(fixture.shortcuts).toHaveBeenLastCalledWith({ enabled: false });
    fixture.context.features.workspace.sceneEdit = null;
  });

  it('publishes live health and recording changes and respects overlay shortcuts', async () => {
    Reflect.set(window, 'castApi', { startStreamRuntime: async () => undefined });
    fixture.workbench.state.workbenchMode = 'stream';
    fixture.figures.bitrateKbps = 2500;
    fixture.figures.captureMissedFrames = 2;
    fixture.context.features.ndi = { sending: true, missedFrames: 4 };
    fixture.context.features.streaming = { outputStatuses: { a: { state: 'live', repeatedFrames: 7 }, b: { state: 'stopped', repeatedFrames: 10 } }, streamStatus: { state: 'live' }, streamHealth: { output: { stalled: true, backpressure: false } } };
    fixture.context.features.recording.recordingStartedAt = 5;
    fixture.context.features.replayBuffer.replayBufferStartedAt = 7;
    const view = render(host());
    await screen.findByText('Open audio settings');
    await waitFor(() => {
      expect(fixture.figuresPublished).toHaveBeenCalledWith(expect.objectContaining({ bitrateKbps: 2500, captureMissedFrames: 2, ndiMissedFrames: 4, repeatedFrames: 7 }));
      expect(fixture.summaryPublished).toHaveBeenCalledWith({ text: 'Live · stream unstable · Recording · Replay buffer on', tone: 'warning' });
    });
    fixture.workbench.overlayStack.stack = ['dialog'];
    fixture.context.features.streaming = { outputStatuses: {}, streamStatus: { state: 'error' }, streamHealth: {} };
    view.rerender(host());
    expect(fixture.shortcuts).toHaveBeenLastCalledWith({ enabled: false });
    expect(fixture.summaryPublished).toHaveBeenLastCalledWith({ text: 'Stream failed · Recording · Replay buffer on', tone: 'error' });
  });

  it('ignores startup completion after unmount', async () => {
    let finish!: () => void;
    Reflect.set(window, 'castApi', { startStreamRuntime: () => new Promise<void>((resolve) => { finish = resolve; }) });
    const { result, unmount } = renderHook(useStreamRuntimeStart);
    expect(result.current.start.status).toBe('starting');
    unmount();
    await act(async () => { finish(); });
    expect(result.current.start.status).toBe('starting');
  });

  it('recovers a failed subtree without taking down its surroundings', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = true;
    function Content() {
      if (broken) throw new Error('render failed');
      return <div>Recovered</div>;
    }
    render(<><div>Show remains</div><StreamBoundary fallback={(message, reset) => <button onClick={reset}>{message}</button>}><Content /></StreamBoundary></>);
    expect(screen.getByText('Show remains')).toBeTruthy();
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'render failed' }));
    expect(screen.getByText('Recovered')).toBeTruthy();
    log.mockRestore();
  });

  it('maps every Stream settings tab in both directions and rejects unknown pages', () => {
    for (const { page, tab } of STREAM_SETTINGS_ENTRIES) {
      expect(streamSettingsTabFor(page)).toBe(tab);
      expect(streamSettingsPageFor(tab)).toBe(page);
    }
    expect(streamSettingsPageFor('appearance')).toBeNull();
    expect(() => streamSettingsTabFor('invalid' as never)).toThrow('Unknown Stream settings page');
  });
});
