import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SettingsDialog, type SettingsDialogProps } from '../../../../packages/stream-studio/src/dialogs/settings-dialog';
import {
  createDefaultProject,
  createDefaultStreamAudioSettings,
  createDefaultStreamRecordingPreferences,
  createDefaultStreamServiceSettings,
  VIDEO_ENCODER_OPTIONS,
  type StreamProject,
} from '@lumacast/stream-model';

afterEach(cleanup);

const VIDEO_ENCODER_OPTIONS_WIN32 = VIDEO_ENCODER_OPTIONS.filter((option) => option.value === 'h264_mf' || option.value === 'libopenh264');

function renderDialog(overrides: Partial<SettingsDialogProps> & { project?: StreamProject } = {}) {
  const project = overrides.project ?? createDefaultProject('win32');
  // Detached by default (not appended to the document) so focus-restoration
  // is a no-op unless a test explicitly attaches its own opener.
  const settingsOpenerRef = overrides.settingsOpenerRef ?? { current: document.createElement('button') };

  const setProjectValue = vi.fn();
  const onClose = vi.fn();
  const onUpdateMonitoringDevice = vi.fn();
  const setReplayBufferDurationSeconds = vi.fn();

  const props: SettingsDialogProps = {
    settingsOpenerRef,
    onClose,
    project,
    setProjectValue,
    audio: {
      monitorDeviceSelectionSupported: true,
      audioSettings: createDefaultStreamAudioSettings(),
      audioOutputDevices: [],
      audioSettingsError: '',
      onUpdateMonitoringDevice,
    },
    replayBufferDurationSeconds: 30,
    setReplayBufferDurationSeconds,
    replayBufferStartedAt: null,
    recording: {
      recordingPreferences: createDefaultStreamRecordingPreferences(),
      setRecordingPreferences: vi.fn(),
      recordingPreferencesError: '',
      onChooseDirectory: vi.fn(),
      onUseDefaultDirectory: vi.fn(),
      onFilenameBlur: vi.fn(),
    },
    recordingStartedAt: null,
    recordingFinalizing: false,
    videoEncoderOptions: VIDEO_ENCODER_OPTIONS_WIN32,
    systemVideoEncoder: 'h264_mf',
    hotkeys: {
      hotkeyDraft: null,
      sceneSwitchHotkeyDraft: {},
      sourceVisibilityHotkeyDraft: {},
      hotkeyError: '',
      hotkeysWorking: false,
      onCaptureHotkey: vi.fn(),
      onCaptureSceneSwitchHotkey: vi.fn(),
      onCaptureSourceVisibilityHotkey: vi.fn(),
      onApply: vi.fn(),
    },
    initialPage: 'general',
    ...overrides,
  };

  const view = render(<SettingsDialog {...props} />);
  return { project, setProjectValue, onClose, onUpdateMonitoringDevice, setReplayBufferDurationSeconds, props, rerender: view.rerender };
}

describe('SettingsDialog', () => {
  it('shows why stream settings could not be saved on the Stream page', () => {
    const settings = { ...createDefaultStreamServiceSettings(), streamKey: 'k' };
    renderDialog({ initialPage: 'stream', streamServiceSettings: settings, streamSettingsSaveError: 'Secure storage is unavailable on this system.' });
    expect(screen.getByText('Secure storage is unavailable on this system.')).toBeInTheDocument();
  });


  it('locks destination edits when output starts while keeping other settings available', () => {
    const settings = { ...createDefaultStreamServiceSettings(), streamKey: 'test-stream-key' };
    const onSaveStreamServiceSettings = vi.fn();
    const { props, rerender } = renderDialog({ initialPage: 'stream', streamServiceSettings: settings, onSaveStreamServiceSettings });
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Unapplied title' } });
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Unapplied title');

    rerender(<SettingsDialog {...props} streamDestinationsLocked />);

    expect(screen.getByRole('combobox', { name: 'Service' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Title' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue(settings.youtube.title);
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Changed during output' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onSaveStreamServiceSettings).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: 'Video' })).toBeEnabled();
  });

  it('locks only the running service and keeps the rest of the Stream page editable', () => {
    const settings = { ...createDefaultStreamServiceSettings(), streamKey: 'k' };
    const { props, rerender } = renderDialog({ initialPage: 'stream', streamServiceSettings: settings });
    rerender(<SettingsDialog {...props} lockedStreamServices={['zoom']} />);
    expect(screen.getByRole('combobox', { name: 'Service' })).toBeEnabled();
    rerender(<SettingsDialog {...props} lockedStreamServices={[settings.service]} />);
    expect(screen.getByRole('combobox', { name: 'Service' })).toBeDisabled();
  });

  it('renders every settings page in the left nav and switches the visible page content', async () => {
    renderDialog();
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    for (const label of ['General', 'Stream', 'Output', 'Audio', 'Video', 'Hotkeys', 'Advanced']) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('combobox', { name: 'Replay buffer duration' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Video' }));
    expect(screen.getByLabelText('Base (Canvas) width')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Replay buffer duration' })).not.toBeInTheDocument());
  });

  it('disables Apply until the draft is dirty, and enables it after an edit', () => {
    renderDialog({ initialPage: 'video' });
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();

    const frameRate = screen.getByLabelText('Frame rate');
    fireEvent.change(frameRate, { target: { value: '60' } });
    fireEvent.blur(frameRate);
    expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled();
  });

  it('shows each hardware-encoding switch caption once while keeping the switch accessible name', () => {
    renderDialog({ initialPage: 'output' });

    expect(screen.getByRole('switch', { name: 'Use Media Foundation hardware encoding' })).toBeInTheDocument();
    expect(screen.getAllByText('Use Media Foundation hardware encoding', { exact: true })).toHaveLength(1);
    expect(screen.getByRole('switch', { name: 'MP4 hardware encoding' })).toBeInTheDocument();
    expect(screen.getAllByText('MP4 hardware encoding', { exact: true })).toHaveLength(1);
  });

  it('shows an inline confirm before discarding a dirty draft on Cancel, and keeps editing on request', () => {
    const { onClose } = renderDialog({ initialPage: 'video' });
    const frameRate = screen.getByLabelText('Frame rate');
    fireEvent.change(frameRate, { target: { value: '60' } });
    fireEvent.blur(frameRate);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep Editing' }));
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Frame rate')).toHaveValue('60');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes immediately on Cancel when the draft is not dirty', () => {
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('emits only the changed patch group through its callback and closes on OK', () => {
    const { setProjectValue, onClose, onUpdateMonitoringDevice, setReplayBufferDurationSeconds } = renderDialog({ initialPage: 'video' });
    const frameRate = screen.getByLabelText('Frame rate');
    fireEvent.change(frameRate, { target: { value: '60' } });
    fireEvent.blur(frameRate);

    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    expect(setProjectValue).toHaveBeenCalledTimes(1);
    const updater = setProjectValue.mock.calls[0]![0] as (project: StreamProject) => StreamProject;
    const baseProject = createDefaultProject('win32');
    const updated = updater(baseProject);
    expect(updated.output.frameRate).toBe(60);
    expect(updated.output.baseWidth).toBe(baseProject.output.baseWidth);

    expect(onUpdateMonitoringDevice).not.toHaveBeenCalled();
    expect(setReplayBufferDurationSeconds).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('disables OK while a field is invalid and never closes the dialog', () => {
    // NumberField clamps to its min/max on commit, so range errors can no longer
    // be typed in; the filename format is a free-text field that can still be invalid.
    const { onClose } = renderDialog({ initialPage: 'output' });
    fireEvent.change(screen.getByLabelText('Filename format'), { target: { value: 'bad/name' } });
    expect(screen.getByRole('button', { name: 'OK' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('clamps an out-of-range frame rate to the maximum instead of leaving the draft invalid', () => {
    renderDialog({ initialPage: 'video' });
    const frameRate = screen.getByLabelText('Frame rate');
    fireEvent.change(frameRate, { target: { value: '9999' } });
    fireEvent.blur(frameRate);
    expect(frameRate).toHaveValue('240');
    expect(screen.getByRole('button', { name: 'OK' })).toBeEnabled();
  });

  it('shows a disabled, note-free empty state on the Stream page when no streamServiceSettings prop is provided', () => {
    renderDialog({ initialPage: 'stream' });
    expect(screen.getByText('Stream service settings unavailable')).toBeInTheDocument();
  });

  it('keeps recording conversion available on Advanced and exposes the full filename token reference', () => {
    const onRemuxRecording = vi.fn();
    renderDialog({ initialPage: 'advanced', onRemuxRecording });

    fireEvent.click(screen.getByRole('button', { name: 'Convert to MP4…' }));
    expect(onRemuxRecording).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Repackages MKV or WebM without re-encoding. The original file stays intact.')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Filename tokens'));
    expect(screen.getByText('%CCYY')).toBeInTheDocument();
    expect(screen.getByText('%ss')).toBeInTheDocument();
  });

  it('restores focus to the opener control on unmount', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    renderDialog({ settingsOpenerRef: { current: opener } });
    cleanup();
    expect(opener).toHaveFocus();
    opener.remove();
  });
});
