import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  createDefaultProject,
  createDefaultStreamAudioSettings,
  createDefaultStreamRecordingPreferences,
  createDefaultStreamServiceSettings,
  getStreamKey,
  updateStreamServiceSettings,
  VIDEO_ENCODER_OPTIONS,
  type StreamAPI,
} from '@lumacast/stream-model';
import { StreamSettingsPage } from '../../../../packages/stream-studio/src/application/stream-settings-page';
import { StreamStudioContext, type StreamStudioContextValue } from '../../../../packages/stream-studio/src/application/stream-studio-context';
import { WorkbenchProvider, type WorkbenchContextValue } from '../../../../packages/stream-studio/src/application/workbench-context';
import { STREAM_SETTINGS_PAGES } from '../../../../packages/stream-studio/src/features/channels';

afterEach(cleanup);

function renderPage(page: (typeof STREAM_SETTINGS_PAGES)[number], overrides: { customActive?: boolean; providerBusy?: boolean; settingsLoaded?: boolean } = {}) {
  const setStreamServiceSettings = vi.fn();
  let settingsCommit: (() => void | Promise<void>) | undefined;
  const setProjectValue = vi.fn();
  const handleRecordingFilenameBlur = vi.fn();
  const api = {
    getYouTubeAccount: vi.fn().mockResolvedValue(null),
    getZoomAccount: vi.fn().mockResolvedValue(null),
    listYouTubeStreams: vi.fn().mockResolvedValue([]),
    listZoomMeetings: vi.fn().mockResolvedValue([]),
  } as unknown as StreamAPI;
  const encoders = VIDEO_ENCODER_OPTIONS.filter((option) => option.value === 'h264_mf' || option.value === 'libopenh264');
  const workbench = {
    api,
    platform: 'win32',
    features: {
      workspace: { setProjectValue },
      streaming: {
        streamServiceSettings: createDefaultStreamServiceSettings(),
        streamServiceSettingsLoaded: overrides.settingsLoaded ?? true,
        registerSettingsCommit: (commit: () => void | Promise<void>) => {
          settingsCommit = commit;
          return () => { if (settingsCommit === commit) settingsCommit = undefined; };
        },
        outputStatuses: {},
        streamSettingsSaveError: null,
        isOutputActive: (id: string) => Boolean(overrides.customActive) && id === 'custom',
        setStreamServiceSettings,
      },
      capture: { audioSettings: createDefaultStreamAudioSettings(), audioOutputDevices: [], audioSettingsError: '', updateMonitoringDevice: vi.fn() },
      recording: {
        recordingPreferences: createDefaultStreamRecordingPreferences(), setRecordingPreferences: vi.fn(), recordingPreferencesError: '',
        chooseRecordingDirectory: vi.fn(), useDefaultRecordingDirectory: vi.fn(), handleRecordingFilenameBlur,
        recordingStartedAt: null, recordingFinalizing: false, remuxRecording: vi.fn(),
      },
      replayBuffer: { replayBufferDurationSeconds: 30, setReplayBufferDurationSeconds: vi.fn(), replayBufferStartedAt: null },
    },
    runtime: { project: createDefaultProject('win32') },
    actions: { beginProviderOperation: () => () => undefined, hasProviderOperations: () => Boolean(overrides.providerBusy) },
  } as unknown as WorkbenchContextValue;
  const studio = {
    hotkeys: { hotkeyDraft: null, sceneSwitchHotkeyDraft: {}, sourceVisibilityHotkeyDraft: {}, hotkeyError: '', hotkeysWorking: false, captureHotkey: vi.fn(), captureSceneSwitchHotkey: vi.fn(), captureSourceVisibilityHotkey: vi.fn(), applyHotkeys: vi.fn() },
    settings: { videoEncoderOptions: encoders, systemVideoEncoder: 'h264_mf', monitorDeviceSelectionSupported: true },
  } as unknown as StreamStudioContextValue;
  const surface = (nextPage: typeof page) => (
    <StreamStudioContext.Provider value={studio}>
      <WorkbenchProvider value={workbench}>
        <StreamSettingsPage page={nextPage} />
      </WorkbenchProvider>
    </StreamStudioContext.Provider>
  );
  const view = render(surface(page));
  return { ...view, workbench, setStreamServiceSettings, setProjectValue, handleRecordingFilenameBlur,
    showPage: (nextPage: typeof page) => view.rerender(surface(nextPage)),
    commit: () => act(() => { void settingsCommit?.(); }),
    flush: () => settingsCommit?.(),
  };
}

describe('StreamSettingsPage', () => {
  it.each(STREAM_SETTINGS_PAGES)('renders the %s page', (page) => {
    const { container } = renderPage(page);
    expect(container.firstElementChild).not.toBeNull();
    expect(container.textContent?.length ?? 0).toBeGreaterThan(0);
  });

  it('puts the accounts and custom server on the Channels page', async () => {
    renderPage('channels');
    expect(await screen.findByRole('region', { name: 'YouTube account' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Zoom account' })).toBeInTheDocument();
    expect(screen.getByText('Server URL')).toBeInTheDocument();
  });

  it('applies a valid custom server edit and keeps the YouTube and Zoom choices', async () => {
    const { setStreamServiceSettings } = renderPage('channels');
    fireEvent.change(await screen.findByPlaceholderText(/RTMP/), { target: { value: 'rtmp://live.example.com/app' } });
    await vi.waitFor(() => expect(setStreamServiceSettings).toHaveBeenCalled());
    const update = setStreamServiceSettings.mock.calls[0][0] as (current: ReturnType<typeof createDefaultStreamServiceSettings>) => ReturnType<typeof createDefaultStreamServiceSettings>;
    const current = updateStreamServiceSettings(createDefaultStreamServiceSettings(), { service: 'twitch', streamKey: 'twitch-key' });
    const next = update({ ...current, youtube: { ...current.youtube, broadcastId: 'kept' } });
    expect(next.customServer).toBe('rtmp://live.example.com/app');
    expect(next.youtube.broadcastId).toBe('kept');
    expect(getStreamKey(updateStreamServiceSettings(next, { service: 'twitch' }))).toBe('twitch-key');
  });

  it('keeps the custom server read-only while it runs', async () => {
    renderPage('channels', { customActive: true });
    expect(await screen.findByPlaceholderText(/RTMP/)).toBeDisabled();
  });

  it('saves edits made before a provider operation or output started', async () => {
    const state = { customActive: false, providerBusy: false };
    const view = renderPage('channels', state);
    fireEvent.change(await screen.findByPlaceholderText(/RTMP/), { target: { value: 'rtmp://live.example.com/app' } });
    state.customActive = true;
    state.providerBusy = true;
    view.showPage('channels');
    expect(screen.getByPlaceholderText(/RTMP/)).toBeDisabled();
    view.commit();
    expect(view.setStreamServiceSettings).toHaveBeenCalledTimes(1);
    const update = view.setStreamServiceSettings.mock.calls[0][0] as (current: ReturnType<typeof createDefaultStreamServiceSettings>) => ReturnType<typeof createDefaultStreamServiceSettings>;
    expect(update(createDefaultStreamServiceSettings()).customServer).toBe('rtmp://live.example.com/app');
  });

  it('splits encoding and recording fields across their pages', () => {
    const encoding = renderPage('encoding');
    const encodingText = encoding.container.textContent ?? '';
    expect(encodingText).not.toContain('Replay buffer');
    cleanup();
    const recording = renderPage('recording');
    expect(recording.container.textContent).toContain('Replay buffer');
  });

  it('keeps invalid recording fields visible on return while committing video edits immediately', () => {
    const view = renderPage('recording');
    fireEvent.change(screen.getByRole('textbox', { name: 'Filename format' }), { target: { value: '' } });
    expect(screen.getByText('Enter a valid filename format.')).toBeInTheDocument();
    view.showPage('video');
    expect(screen.getByText(/Invalid values on Recording/)).toBeInTheDocument();
    const frameRate = screen.getByRole('spinbutton', { name: 'Frame rate' });
    fireEvent.change(frameRate, { target: { value: '60' } });
    fireEvent.blur(frameRate);
    view.commit();
    expect(view.setProjectValue).toHaveBeenCalledTimes(1);
    const project = createDefaultProject('win32');
    const update = view.setProjectValue.mock.calls[0][0] as (current: typeof project) => typeof project;
    expect(update(project).output.frameRate).toBe(60);
    expect(view.handleRecordingFilenameBlur).not.toHaveBeenCalled();
    view.showPage('recording');
    expect(screen.getByText('Enter a valid filename format.')).toBeInTheDocument();
  });

  it('keeps an invalid scaled dimension out of the project while saving another video edit', () => {
    const view = renderPage('video');
    const width = screen.getByRole('spinbutton', { name: 'Output (Scaled) width' });
    fireEvent.change(width, { target: { value: '1921' } });
    fireEvent.blur(width);
    expect(screen.getByText('Output width must be an even number.')).toBeInTheDocument();
    const frameRate = screen.getByRole('spinbutton', { name: 'Frame rate' });
    fireEvent.change(frameRate, { target: { value: '60' } });
    fireEvent.blur(frameRate);
    view.commit();
    const project = createDefaultProject('win32');
    const update = view.setProjectValue.mock.calls[0][0] as (current: typeof project) => typeof project;
    expect(update(project).output.width).toBe(project.output.width);
    expect(update(project).output.frameRate).toBe(60);
  });

  it('commits a valid edit when settings closes before the debounce', () => {
    const view = renderPage('recording');
    fireEvent.change(screen.getByRole('textbox', { name: 'Filename format' }), { target: { value: 'Recording %CCYY' } });
    view.showPage('video');
    view.unmount();
    expect(view.handleRecordingFilenameBlur).toHaveBeenCalledWith('Recording %CCYY');
  });

  it('adopts settings loaded after the page mounts without replacing a local edit', () => {
    const view = renderPage('recording');
    fireEvent.change(screen.getByRole('textbox', { name: 'Filename format' }), { target: { value: 'Local %CCYY' } });
    const recording = view.workbench.features.recording;
    recording.recordingPreferences = { directory: '/saved', filenameFormat: 'Saved %CCYY' };
    view.showPage('recording');
    expect(screen.getByRole('textbox', { name: 'Filename format' })).toHaveValue('Local %CCYY');
    expect(screen.getByDisplayValue('/saved')).toBeInTheDocument();
    view.commit();
    expect(view.handleRecordingFilenameBlur).toHaveBeenCalledWith('Local %CCYY');
  });

  it('adopts service settings loaded after the Channels page mounts', async () => {
    const view = renderPage('channels', { settingsLoaded: false });
    await screen.findAllByRole('button', { name: 'Connect' });
    expect(screen.getByText('Stream service settings unavailable')).toBeInTheDocument();
    const streaming = view.workbench.features.streaming;
    streaming.streamServiceSettings = { ...createDefaultStreamServiceSettings(), customServer: 'rtmp://saved.example/live' };
    streaming.streamServiceSettingsLoaded = true;
    view.showPage('channels');
    expect(await screen.findByPlaceholderText(/RTMP/)).toHaveValue('rtmp://saved.example/live');
    view.commit();
    expect(view.setStreamServiceSettings).not.toHaveBeenCalled();
  });

  it('waits for a pending preference save after leaving settings and retries a failure', async () => {
    const view = renderPage('recording');
    let rejectSave!: (error: unknown) => void;
    const pending = new Promise<void>((_, reject) => { rejectSave = reject; });
    view.handleRecordingFilenameBlur.mockReturnValueOnce(pending).mockResolvedValueOnce(undefined);
    fireEvent.change(screen.getByRole('textbox', { name: 'Filename format' }), { target: { value: 'Recording %CCYY' } });
    view.unmount();
    expect(view.handleRecordingFilenameBlur).toHaveBeenCalledTimes(1);
    await act(async () => { rejectSave(new Error('Disk full')); await pending.catch(() => undefined); });
    expect(view.flush).toBeDefined();
    await act(async () => { await view.flush(); });
    expect(view.handleRecordingFilenameBlur).toHaveBeenCalledTimes(2);
  });

  it('propagates a pending preference save failure to quit', async () => {
    const view = renderPage('recording');
    view.handleRecordingFilenameBlur.mockRejectedValueOnce(new Error('Disk full'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Filename format' }), { target: { value: 'Recording %CCYY' } });
    await act(async () => { await expect(view.flush()).rejects.toThrow('Disk full'); });
  });
});
