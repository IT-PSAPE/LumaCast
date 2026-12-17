import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  createDefaultProject,
  createDefaultStreamAudioSettings,
  createDefaultStreamRecordingPreferences,
  createDefaultStreamServiceSettings,
  VIDEO_ENCODER_OPTIONS,
  type StreamAPI,
} from '@lumacast/stream-model';
import { StreamSettingsPage } from '../../../../packages/stream-studio/src/application/stream-settings-page';
import { StreamStudioContext, type StreamStudioContextValue } from '../../../../packages/stream-studio/src/application/stream-studio-context';
import { WorkbenchProvider, type WorkbenchContextValue } from '../../../../packages/stream-studio/src/application/workbench-context';
import { STREAM_SETTINGS_PAGES } from '../../../../packages/stream-studio/src/features/channels';

afterEach(cleanup);

function renderPage(page: (typeof STREAM_SETTINGS_PAGES)[number], overrides: { customActive?: boolean } = {}) {
  const setStreamServiceSettings = vi.fn();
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
      workspace: { setProjectValue: vi.fn() },
      streaming: {
        streamServiceSettings: createDefaultStreamServiceSettings(),
        outputStatuses: {},
        streamSettingsSaveError: null,
        isOutputActive: (id: string) => Boolean(overrides.customActive) && id === 'custom',
        setStreamServiceSettings,
      },
      capture: { audioSettings: createDefaultStreamAudioSettings(), audioOutputDevices: [], audioSettingsError: '', updateMonitoringDevice: vi.fn() },
      recording: {
        recordingPreferences: createDefaultStreamRecordingPreferences(), setRecordingPreferences: vi.fn(), recordingPreferencesError: '',
        chooseRecordingDirectory: vi.fn(), useDefaultRecordingDirectory: vi.fn(), handleRecordingFilenameBlur: vi.fn(),
        recordingStartedAt: null, recordingFinalizing: false, remuxRecording: vi.fn(),
      },
      replayBuffer: { replayBufferDurationSeconds: 30, setReplayBufferDurationSeconds: vi.fn(), replayBufferStartedAt: null },
    },
    runtime: { project: createDefaultProject('win32') },
    actions: { beginProviderOperation: () => () => undefined, hasProviderOperations: () => false },
  } as unknown as WorkbenchContextValue;
  const studio = {
    hotkeys: { hotkeyDraft: null, sceneSwitchHotkeyDraft: {}, sourceVisibilityHotkeyDraft: {}, hotkeyError: '', hotkeysWorking: false, captureHotkey: vi.fn(), captureSceneSwitchHotkey: vi.fn(), captureSourceVisibilityHotkey: vi.fn(), applyHotkeys: vi.fn() },
    settings: { videoEncoderOptions: encoders, systemVideoEncoder: 'h264_mf', monitorDeviceSelectionSupported: true },
  } as unknown as StreamStudioContextValue;
  const view = render(
    <StreamStudioContext.Provider value={studio}>
      <WorkbenchProvider value={workbench}>
        <StreamSettingsPage page={page} />
      </WorkbenchProvider>
    </StreamStudioContext.Provider>,
  );
  return { ...view, setStreamServiceSettings };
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
    const current = createDefaultStreamServiceSettings();
    const next = update({ ...current, youtube: { ...current.youtube, broadcastId: 'kept' } });
    expect(next.customServer).toBe('rtmp://live.example.com/app');
    expect(next.youtube.broadcastId).toBe('kept');
  });

  it('keeps the custom server read-only while it runs', async () => {
    renderPage('channels', { customActive: true });
    expect(await screen.findByPlaceholderText(/RTMP/)).toBeDisabled();
  });

  it('splits encoding and recording fields across their pages', () => {
    const encoding = renderPage('encoding');
    const encodingText = encoding.container.textContent ?? '';
    expect(encodingText).not.toContain('Replay buffer');
    cleanup();
    const recording = renderPage('recording');
    expect(recording.container.textContent).toContain('Replay buffer');
  });
});
