import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  createDefaultProject,
  createDefaultStreamServiceSettings,
  type StreamAPI,
  type StreamRuntimeStatus,
  type StreamServiceSettings,
} from '@lumacast/stream-model';
import { ChannelAddMenu, ChannelList } from '../../../../packages/stream-studio/src/features/channels';
import { CHANNELS_STORAGE_KEY } from '../../../../packages/stream-studio/src/features/channels/channel-visibility';
import { StreamStudioContext, type StreamStudioContextValue } from '../../../../packages/stream-studio/src/application/stream-studio-context';
import { WorkbenchProvider, type WorkbenchContextValue } from '../../../../packages/stream-studio/src/application/workbench-context';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

interface Harness {
  active: Set<string>;
  statuses: Record<string, StreamRuntimeStatus>;
  settings: StreamServiceSettings;
  recording: { startedAt: number | null; pausedAt: number | null; finalizing: boolean };
  replayStartedAt: number | null;
  ndiInUse?: boolean;
  errors?: { recording?: string | null; replay?: string | null; ndi?: string | null };
}

function makeContext(h: Harness, spies: Record<string, ReturnType<typeof vi.fn>>): WorkbenchContextValue {
  const api = {
    getYouTubeAccount: vi.fn().mockResolvedValue(null),
    getZoomAccount: vi.fn().mockResolvedValue(null),
    listYouTubeStreams: vi.fn().mockResolvedValue([]),
    listZoomMeetings: vi.fn().mockResolvedValue([]),
    openExternal: vi.fn().mockResolvedValue(undefined),
    ndi: {},
  } as unknown as StreamAPI;
  const project = createDefaultProject('darwin');
  return {
    api,
    platform: 'darwin',
    working: false,
    features: {
      workspace: { setProjectValue: spies.setProjectValue },
      streaming: {
        streamServiceSettings: h.settings,
        outputStatuses: h.statuses,
        outputStartedAt: {},
        isOutputActive: (id: string) => h.active.has(id),
        goLiveForService: spies.goLive,
        stopStreaming: spies.stop,
        setStreamServiceSettings: vi.fn(),
      },
      recording: {
        recordingStartedAt: h.recording.startedAt,
        recordingPausedAt: h.recording.pausedAt,
        recordingFinalizing: h.recording.finalizing,
        startRecording: spies.startRecording,
        pauseRecording: spies.pauseRecording,
        resumeRecording: spies.resumeRecording,
        stopRecording: spies.stopRecording,
        recordingError: h.errors?.recording ?? null,
        showRecordingsFolder: vi.fn(),
      },
      replayBuffer: {
        replayBufferDurationSeconds: 30,
        setReplayBufferDurationSeconds: vi.fn(),
        replayBufferStartedAt: h.replayStartedAt,
        canSaveReplay: true,
        replayBufferError: h.errors?.replay ?? null,
        startReplayBuffer: spies.startReplay,
        stopReplayBuffer: spies.stopReplay,
        saveReplay: spies.saveReplay,
      },
      ndi: { sendError: h.errors?.ndi ?? null, sending: false, starting: false, stopping: false,
        sendOwner: h.ndiInUse ? Symbol('Cast output') : null, studioOwnsSender: false, startSending: vi.fn(), stopSending: vi.fn() },
    },
    runtime: { project, clockNow: 1_000_000, recordingDuration: '00:05' },
    actions: { beginProviderOperation: () => () => undefined, setActionError: vi.fn() },
  } as unknown as WorkbenchContextValue;
}

function setup(overrides: Partial<Harness> = {}, appName = 'LumaStream') {
  const harness: Harness = {
    active: new Set(),
    statuses: {},
    settings: createDefaultStreamServiceSettings(),
    recording: { startedAt: null, pausedAt: null, finalizing: false },
    replayStartedAt: null,
    ...overrides,
  };
  const spies = Object.fromEntries(
    ['setProjectValue', 'goLive', 'stop', 'startRecording', 'pauseRecording', 'resumeRecording', 'stopRecording', 'startReplay', 'stopReplay', 'saveReplay']
      .map((name) => [name, vi.fn()]),
  ) as Record<string, ReturnType<typeof vi.fn>>;
  const onOpenSettings = vi.fn();
  const view = (h: Harness) => (
    <StreamStudioContext.Provider value={{ appName, registerChannelList: () => () => undefined } as unknown as StreamStudioContextValue}>
      <WorkbenchProvider value={makeContext(h, spies)}>
        <ChannelAddMenu />
        <ChannelList onOpenSettings={onOpenSettings} />
      </WorkbenchProvider>
    </StreamStudioContext.Provider>
  );
  const utils = render(view(harness));
  return { ...utils, harness, spies, onOpenSettings, update: (next: Harness) => utils.rerender(view(next)) };
}

const card = (name: string) => screen.getByRole('region', { name });

describe('ChannelList', () => {
  it('shows the default channels and leaves out the custom server', () => {
    setup();
    for (const name of ['YouTube', 'Zoom', 'Recording', 'NDI', 'Replay buffer']) expect(card(name)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Custom server' })).not.toBeInTheDocument();
  });

  it('asks to connect an account from Settings, on the channels page', async () => {
    const { onOpenSettings } = setup();
    const zoom = card('Zoom');
    fireEvent.click(await within(zoom).findByRole('button', { name: 'Connect' }));
    expect(onOpenSettings).toHaveBeenCalledWith('channels');
  });

  it('starts recording, then pauses and resumes it', () => {
    const { spies, harness, update } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(spies.startRecording).toHaveBeenCalledOnce();

    update({ ...harness, recording: { startedAt: 1, pausedAt: null, finalizing: false } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause recording' }));
    expect(spies.pauseRecording).toHaveBeenCalledOnce();

    update({ ...harness, recording: { startedAt: 1, pausedAt: 2, finalizing: false } });
    fireEvent.click(screen.getByRole('button', { name: 'Resume recording' }));
    expect(spies.resumeRecording).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    expect(spies.stopRecording).toHaveBeenCalledOnce();
  });

  it('starts the replay buffer and saves a replay while it runs', () => {
    const { spies, harness, update } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Start Replay buffer' }));
    expect(spies.startReplay).toHaveBeenCalledOnce();
    update({ ...harness, replayStartedAt: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Save replay' }));
    expect(spies.saveReplay).toHaveBeenCalledOnce();
  });

  it('shows one failure on its own card only, announced as an alert', () => {
    setup({
      active: new Set(['zoom']),
      statuses: { youtube: { state: 'error', message: 'YouTube refused the stream.' }, zoom: { state: 'live' } },
    });
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(within(card('YouTube')).getByRole('alert')).toHaveTextContent('YouTube streaming failed.');
    expect(within(card('Zoom')).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(card('Zoom')).getByRole('button', { name: 'Stop Zoom' })).toBeInTheDocument();
  });

  it('stops the running channel without touching the others', () => {
    const { spies } = setup({ active: new Set(['zoom']), statuses: { zoom: { state: 'live' } } });
    fireEvent.click(within(card('Zoom')).getByRole('button', { name: 'Stop Zoom' }));
    expect(spies.stop).toHaveBeenCalledWith('zoom');
    expect(spies.stop).toHaveBeenCalledTimes(1);
  });

  it('removes a channel, remembers it, and offers it again in the Add menu', async () => {
    setup();
    fireEvent.click(within(card('NDI')).getByRole('button', { name: 'NDI actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'NDI' })).not.toBeInTheDocument());
    expect(JSON.parse(localStorage.getItem(CHANNELS_STORAGE_KEY) ?? '[]')).not.toContain('ndi');

    fireEvent.click(screen.getByRole('button', { name: 'Add channel' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'NDI' }));
    await waitFor(() => expect(card('NDI')).toBeInTheDocument());
  });

  it('adds the custom server from the Add menu', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add channel' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Custom server…' }));
    await waitFor(() => expect(card('Custom server')).toBeInTheDocument());
    expect(JSON.parse(localStorage.getItem(CHANNELS_STORAGE_KEY) ?? '[]')).toContain('custom');
  });

  it('does not let a running channel be removed', async () => {
    setup({ active: new Set(['zoom']), statuses: { zoom: { state: 'live' } } });
    fireEvent.click(within(card('Zoom')).getByRole('button', { name: 'Zoom actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Remove' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps the remembered channels across a remount', () => {
    localStorage.setItem(CHANNELS_STORAGE_KEY, JSON.stringify(['recording']));
    setup();
    expect(card('Recording')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'YouTube' })).not.toBeInTheDocument();
  });

  it.each([
    ['Recording', 'recording', 'Start recording', 'Could not start recording: disk full'],
    ['Replay buffer', 'replay', 'Start Replay buffer', 'Could not start replay buffer: no encoder'],
    ['NDI', 'ndi', 'Start NDI', 'NDI output: runtime missing'],
  ] as const)('shows a failed %s output on its own card and lets it start again', (name, key, startLabel, message) => {
    const { harness, update, spies } = setup({ errors: { [key]: message } });
    const failed = card(name);
    expect(failed).toHaveAttribute('data-state', 'failed');
    expect(within(failed).getByText('Failed')).toBeInTheDocument();
    expect(within(failed).getByRole('alert')).toHaveTextContent(message);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    for (const other of ['YouTube', 'Zoom', 'Recording', 'NDI', 'Replay buffer'].filter((n) => n !== name)) {
      expect(card(other)).not.toHaveAttribute('data-state', 'failed');
    }
    const start = within(failed).getByRole('button', { name: startLabel });
    expect(start).toBeEnabled();
    fireEvent.click(start);
    expect(spies.startRecording.mock.calls.length + spies.startReplay.mock.calls.length).toBe(key === 'ndi' ? 0 : 1);
    update({ ...harness, errors: {} });
    expect(card(name)).not.toHaveAttribute('data-state', 'failed');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the running state when a replay could not be saved', () => {
    setup({ replayStartedAt: 1, errors: { replay: 'Replay could not be saved: disk full' } });
    const replay = card('Replay buffer');
    expect(replay).toHaveAttribute('data-state', 'live');
    expect(within(replay).getByText('On')).toBeInTheDocument();
    expect(within(replay).getByRole('alert')).toHaveTextContent('Replay could not be saved');
  });

  it('names the default NDI sender after the hosting app', () => {
    setup({}, 'LumaCast');
    expect(screen.getByRole('textbox', { name: 'NDI sender name' })).toHaveValue('LumaCast Program');
  });

  it('disables the Stream NDI control while another output owns the sender', () => {
    const { harness, update } = setup({ ndiInUse: true });
    const ndi = card('NDI');
    expect(ndi).toHaveAttribute('data-state', 'disconnected');
    expect(within(ndi).getByText('Stream NDI is in use by another output.')).toBeInTheDocument();
    expect(within(ndi).getByRole('button', { name: 'Start NDI' })).toBeDisabled();
    expect(within(ndi).queryByRole('button', { name: 'Stop NDI' })).not.toBeInTheDocument();
    update({ ...harness, ndiInUse: false });
    expect(within(ndi).getByRole('button', { name: 'Start NDI' })).toBeEnabled();
  });

  it('keeps LumaStream Program as the default sender name', () => {
    setup();
    expect(screen.getByRole('textbox', { name: 'NDI sender name' })).toHaveValue('LumaStream Program');
  });
});
