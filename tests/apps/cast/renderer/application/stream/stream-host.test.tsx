import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';

// The Stream host with a fake studio: nothing loads before the first visit, the provider mounts once and survives
// mode changes, start failures can be retried, settings pages portal into the Settings outlet, shortcuts follow the
// mode and the overlay stack, and the status bar gets (and loses) Stream's figures.

const fakes = vi.hoisted(() => ({
  mode: 'show' as string,
  settingsTab: 'appearance' as string,
  overlays: [] as string[],
  setSettingsTab: vi.fn(),
  setWorkbenchMode: vi.fn(),
  providerMounts: 0,
  providerUnmounts: 0,
  providerProps: null as null | Record<string, unknown>,
  shortcutEnabled: [] as boolean[],
  studio: { ready: true, loadingError: '', retryLoad: vi.fn() },
  figures: { bitrateKbps: 2500 as number | null, droppedFrames: 3 as number | null, droppedPercent: 0.1 as number | null, diskFreeBytes: 9000 as number | null },
  channels: { shown: ['youtube'] as string[] },
  features: {
    streaming: { streamStatus: { state: 'idle' } as { state: string }, streamHealth: {} as Record<string, unknown> },
    recording: { recordingStartedAt: null as number | null, recordingPausedAt: null as number | null, recordingFinalizing: false },
    replayBuffer: { replayBufferStartedAt: null as number | null },
  },
  screenProps: null as null | { onOpenSettings: (page: string) => void },
  publishFigures: vi.fn(),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({
    state: { workbenchMode: fakes.mode, settingsTab: fakes.settingsTab },
    actions: { setSettingsTab: fakes.setSettingsTab, setWorkbenchMode: fakes.setWorkbenchMode },
    overlayStack: { stack: fakes.overlays },
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/features/observability', async (importActual) => ({
  ...(await importActual<typeof import('../../../../../../apps/cast/renderer/features/observability')>()),
  publishStreamFigures: fakes.publishFigures,
}));

vi.mock('@lumacast/stream-studio/styles.css', () => ({}));
vi.mock('@lumacast/stream-studio', () => ({
  CHANNEL_KINDS: ['youtube', 'twitch', 'zoom'],
  StreamStudioProvider: (props: { children: React.ReactNode } & Record<string, unknown>) => {
    fakes.providerProps = props;
    useEffect(() => {
      fakes.providerMounts += 1;
      return () => { fakes.providerUnmounts += 1; };
    }, []);
    return <div data-testid="provider">{props.children}</div>;
  },
  StreamSettingsPage: ({ page }: { page: string }) => <div data-testid="settings-page">{page}</div>,
  useStreamStudio: () => fakes.studio,
  useStreamFigures: () => fakes.figures,
  useChannelVisibility: () => fakes.channels,
  useWorkbenchContext: () => ({ features: fakes.features }),
  useStreamShortcuts: ({ enabled }: { enabled: boolean }) => { fakes.shortcutEnabled.push(enabled); },
}));

vi.mock('../../../../../../apps/cast/renderer/screens/stream/page', () => ({
  StreamScreen: (props: { onOpenSettings: (page: string) => void }) => {
    fakes.screenProps = props;
    return <div data-testid="stream-screen" />;
  },
}));

import { StreamHost } from '../../../../../../apps/cast/renderer/application/stream';
import { useOutputChannelsStore } from '../../../../../../apps/cast/renderer/contexts/output-channels';
import { StreamSettingsOutlet } from '../../../../../../apps/cast/renderer/features/stream-settings';
import { publishStreamSummary, useStreamSummary } from '../../../../../../apps/cast/renderer/features/observability';

const startStreamRuntime = vi.fn<() => Promise<void>>();

beforeEach(() => {
  fakes.mode = 'show';
  fakes.settingsTab = 'appearance';
  fakes.overlays = [];
  fakes.providerMounts = 0;
  fakes.providerUnmounts = 0;
  fakes.providerProps = null;
  fakes.shortcutEnabled = [];
  fakes.studio = { ready: true, loadingError: '', retryLoad: vi.fn() };
  fakes.channels = { shown: ['youtube'] };
  fakes.features.streaming = { streamStatus: { state: 'idle' }, streamHealth: {} };
  fakes.features.recording = { recordingStartedAt: null, recordingPausedAt: null, recordingFinalizing: false };
  fakes.features.replayBuffer = { replayBufferStartedAt: null };
  startStreamRuntime.mockReset();
  startStreamRuntime.mockResolvedValue(undefined);
  (window as unknown as { castApi: unknown }).castApi = { startStreamRuntime };
  (window as unknown as { streamApi: unknown }).streamApi = { fake: true };
  fakes.publishFigures.mockClear();
  publishStreamSummary(null);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'castApi');
  Reflect.deleteProperty(window, 'streamApi');
});

function Harness() {
  return <><StreamSettingsOutlet /><StreamHost /></>;
}

function setMode(view: ReturnType<typeof render>, mode: string, settingsTab = 'appearance') {
  fakes.mode = mode;
  fakes.settingsTab = settingsTab;
  view.rerender(<Harness />);
}

async function openStream(view: ReturnType<typeof render>) {
  setMode(view, 'stream');
  await screen.findByTestId('stream-screen');
}

describe('StreamHost — first visit', () => {
  it('renders nothing and starts nothing until Stream is opened', async () => {
    const view = render(<Harness />);
    for (const mode of ['show', 'item-editor', 'settings']) setMode(view, mode);
    setMode(view, 'settings', 'appearance');
    await act(async () => {});
    expect(startStreamRuntime).not.toHaveBeenCalled();
    expect(fakes.providerMounts).toBe(0);
    expect(document.querySelector('[data-ui-region="stream-host"]')).toBeNull();
  });

  it('starts the runtime once on the first visit, then draws the Stream screen inside the provider', async () => {
    const view = render(<Harness />);
    setMode(view, 'stream');
    expect(await screen.findByText('Starting Stream')).not.toBeNull();
    await screen.findByTestId('stream-screen');
    expect(startStreamRuntime).toHaveBeenCalledTimes(1);
    expect(fakes.providerMounts).toBe(1);
    expect(screen.getByTestId('provider').contains(screen.getByTestId('stream-screen'))).toBe(true);
    expect(fakes.providerProps).toMatchObject({ api: { fake: true } });
  });

  it('starts behind another screen for an output fed by Stream, and only once it is on', async () => {
    const before = useOutputChannelsStore.getState();
    const channel = { id: 'projector', name: 'Projector', input: 'stream-program' as const, hiddenLayers: [], destination: { kind: 'display' as const, displayId: null, displayName: null }, autoStart: false };
    useOutputChannelsStore.setState({ channels: [channel], activeIds: new Set() });
    fakes.studio = { ...fakes.studio, ready: false };
    try {
      render(<Harness />);
      await act(async () => {});
      expect(startStreamRuntime).not.toHaveBeenCalled();
      act(() => useOutputChannelsStore.setState({ activeIds: new Set(['projector']) }));
      await screen.findByTestId('provider');
      expect(startStreamRuntime).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('stream-screen')).toBeNull();
    } finally {
      cleanup();
      useOutputChannelsStore.setState(before, true);
    }
  });

  it('runs the runtime start before the studio gets window.streamApi', async () => {
    let release!: () => void;
    startStreamRuntime.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    const view = render(<Harness />);
    setMode(view, 'stream');
    await screen.findByText('Starting Stream');
    expect(fakes.providerMounts).toBe(0);
    await act(async () => release());
    await screen.findByTestId('stream-screen');
    expect(fakes.providerMounts).toBe(1);
  });
});

describe('StreamHost — kept across mode changes', () => {
  it('mounts the provider once and keeps it, hiding the screen, while other modes are open', async () => {
    const view = render(<Harness />);
    await openStream(view);

    setMode(view, 'show');
    expect(screen.queryByTestId('stream-screen')).toBeNull();
    expect(screen.getByText('', { selector: '[data-testid="provider"]' })).not.toBeNull();
    setMode(view, 'item-editor');
    setMode(view, 'stream');
    await screen.findByTestId('stream-screen');

    expect(fakes.providerMounts).toBe(1);
    expect(fakes.providerUnmounts).toBe(0);
    expect(startStreamRuntime).toHaveBeenCalledTimes(1);
  });

  it('keeps the provider when the operator moves on to a non-stream settings page', async () => {
    const view = render(<Harness />);
    await openStream(view);
    setMode(view, 'settings', 'appearance');
    expect(fakes.providerUnmounts).toBe(0);
    expect(screen.queryByTestId('settings-page')).toBeNull();
  });
});

describe('StreamHost — start failure', () => {
  it('shows why Stream could not start and recovers on Retry', async () => {
    startStreamRuntime.mockRejectedValueOnce(new Error('Port in use'));
    const view = render(<Harness />);
    setMode(view, 'stream');

    expect(await screen.findByText('Stream could not start')).not.toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Port in use');
    expect(fakes.providerMounts).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByTestId('stream-screen');
    expect(startStreamRuntime).toHaveBeenCalledTimes(2);
    expect(fakes.providerMounts).toBe(1);
  });

  it('says so when the desktop bridge has no stream runtime', async () => {
    (window as unknown as { castApi: unknown }).castApi = {};
    const view = render(<Harness />);
    setMode(view, 'stream');
    expect(await screen.findByText('Stream could not start')).not.toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Stream needs the desktop app.');
  });
});

describe('StreamHost — settings', () => {
  it('draws a Stream settings page inside the Settings outlet, not the main area', async () => {
    const view = render(<Harness />);
    setMode(view, 'settings', 'stream-recording');
    const page = await screen.findByTestId('settings-page');
    expect(page.textContent).toBe('recording');
    expect(document.querySelector('[data-stream-settings-outlet]')!.contains(page)).toBe(true);
    expect(document.querySelector('[data-ui-region="stream-host"]')).toBeNull();
    expect(screen.queryByTestId('stream-screen')).toBeNull();
    expect(startStreamRuntime).toHaveBeenCalledTimes(1);
  });

  it('waits for the studio to load before showing a page, and offers its retry on failure', async () => {
    fakes.studio = { ready: false, loadingError: 'Could not read settings', retryLoad: vi.fn() };
    const view = render(<Harness />);
    setMode(view, 'settings', 'stream-channels');
    expect(await screen.findByText('Stream could not start')).not.toBeNull();
    expect(screen.queryByTestId('settings-page')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fakes.studio.retryLoad).toHaveBeenCalledTimes(1);
  });

  it('opens the Channels page from the studio and from the Stream screen', async () => {
    const view = render(<Harness />);
    await openStream(view);

    (fakes.providerProps!.onOpenSettings as () => void)();
    expect(fakes.setSettingsTab).toHaveBeenLastCalledWith('stream-channels');
    expect(fakes.setWorkbenchMode).toHaveBeenLastCalledWith('settings');

    fakes.screenProps!.onOpenSettings('audio');
    expect(fakes.setSettingsTab).toHaveBeenLastCalledWith('stream-audio');
    expect(fakes.setWorkbenchMode).toHaveBeenLastCalledWith('settings');
  });

  it('moves between Stream pages without remounting the provider', async () => {
    const view = render(<Harness />);
    setMode(view, 'settings', 'stream-channels');
    await screen.findByTestId('settings-page');
    setMode(view, 'settings', 'stream-video');
    await waitFor(() => expect(screen.getByTestId('settings-page').textContent).toBe('video'));
    expect(fakes.providerMounts).toBe(1);
  });
});

describe('StreamHost — shortcuts', () => {
  const lastEnabled = () => fakes.shortcutEnabled[fakes.shortcutEnabled.length - 1];

  it('enables the studio shortcuts only on the Stream screen with no dialog open', async () => {
    const view = render(<Harness />);
    await openStream(view);
    expect(lastEnabled()).toBe(true);

    fakes.overlays = ['dialog'];
    view.rerender(<Harness />);
    expect(lastEnabled()).toBe(false);

    fakes.overlays = [];
    setMode(view, 'show');
    expect(lastEnabled()).toBe(false);

    setMode(view, 'settings', 'stream-hotkeys');
    await screen.findByTestId('settings-page');
    expect(lastEnabled()).toBe(false);
  });
});

describe('StreamHost — output errors', () => {
  async function suppress(outputId: string, mode: string) {
    const view = render(<Harness />);
    await openStream(view);
    if (mode !== 'stream') setMode(view, mode);
    return (fakes.providerProps!.suppressOutputErrorNotification as (id: string) => boolean)(outputId);
  }

  it('leaves a visible channel\'s failure to its card while Stream is on screen', async () => {
    expect(await suppress('youtube', 'stream')).toBe(true);
  });

  it('lets the global notification through for a channel the screen does not show', async () => {
    expect(await suppress('twitch', 'stream')).toBe(false);
  });

  it('lets the global notification through for outputs that are not channels', async () => {
    expect(await suppress('recording', 'stream')).toBe(false);
  });

  it('lets the global notification through anywhere but the Stream screen', async () => {
    expect(await suppress('youtube', 'show')).toBe(false);
  });
});

describe('StreamHost — runtime stats', () => {
  it('has the studio poll runtime stats only on demand, since the status bar polls system figures itself', async () => {
    const view = render(<Harness />);
    await openStream(view);
    expect(fakes.providerProps!.runtimeStatsPolling).toBe('on-demand');
  });
});

describe('StreamHost — status bar', () => {
  it('publishes the studio\'s figures and clears them on unmount', async () => {
    const view = render(<Harness />);
    await openStream(view);
    expect(fakes.publishFigures).toHaveBeenLastCalledWith({ bitrateKbps: 2500, droppedFrames: 3, droppedPercent: 0.1, diskFreeBytes: 9000 });

    view.unmount();
    expect(fakes.publishFigures).toHaveBeenLastCalledWith(null);
  });

  it('keeps publishing while another mode is open', async () => {
    const view = render(<Harness />);
    await openStream(view);
    fakes.publishFigures.mockClear();
    setMode(view, 'show');
    expect(fakes.publishFigures).not.toHaveBeenCalledWith(null);
  });

  it('publishes a live summary and updates it, then clears it when nothing runs', async () => {
    fakes.features.streaming.streamStatus = { state: 'live' };
    const view = render(<Harness />);
    await openStream(view);
    const read = () => { let value: unknown; const Probe = () => { value = useStreamSummary(); return null; }; render(<Probe />); return value; };
    expect(read()).toEqual({ text: 'Live · stream healthy', tone: 'success' });

    fakes.features.streaming.streamStatus = { state: 'idle' };
    view.rerender(<Harness />);
    expect(read()).toBeNull();
  });

  it('clears the summary when the studio goes', async () => {
    fakes.features.recording.recordingStartedAt = 1;
    const view = render(<Harness />);
    await openStream(view);
    const Probe = () => <span data-testid="summary">{useStreamSummary()?.text ?? 'none'}</span>;
    const probe = render(<Probe />);
    expect(probe.getByTestId('summary').textContent).toBe('Recording');
    view.unmount();
    await waitFor(() => expect(probe.getByTestId('summary').textContent).toBe('none'));
  });
});
