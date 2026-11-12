import { type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type SetStateAction } from 'react';
import { Banner, Checkbox, Field, NumberField, Button, SegmentedControl, Select, Slider, Switch, TextField, Textarea } from '@lumacast/ui';
import type { AudioOutputDeviceOption } from '../audio/audio-output-devices';
import { SCALED_OUTPUT_LIMITS } from '../canvas/output-scaling';
import { flattenSourceNodes } from '../../shared/source-tree';
import { AUDIO_TRACKS, getVideoEncoderRateControlModes, normalizeVideoRateControl, VIDEO_RATE_CONTROL_OPTIONS, type AudioTrack, type RecordingContainer, type StreamAudioSettings, type StreamGlobalHotkeys, type StreamHotkeyAction, type StreamOutputConfiguration, type StreamProject, type StreamRecordingPreferences, type StreamServiceSettings, type VideoEncoderFamily, type YouTubeBroadcastDraft, type YouTubePrivacy } from '../../shared/desktop-api';
import { hardwareEncodingLabelForPlatform, type StreamPlatform } from '../../shared/platform-capabilities';
import { getStreamService, STREAM_SERVICES, validateStreamServiceSettings, type StreamServiceId } from '../../shared/stream-services';
import { type SettingsDraftErrors } from './settings-draft';
import { StreamKeyField } from './stream-key-field';

export interface AudioSettingsBundle {
  monitorDeviceSelectionSupported: boolean;
  audioSettings: StreamAudioSettings;
  audioOutputDevices: AudioOutputDeviceOption[];
  audioSettingsError: string;
  onUpdateMonitoringDevice: (deviceId: string) => void;
}

export interface RecordingPreferencesBundle {
  recordingPreferences: StreamRecordingPreferences;
  setRecordingPreferences: Dispatch<SetStateAction<StreamRecordingPreferences>>;
  recordingPreferencesError: string;
  onChooseDirectory: () => void;
  onUseDefaultDirectory: () => void;
  onFilenameBlur: (filenameFormat: string) => void;
}

export interface HotkeysDraftBundle {
  hotkeyDraft: StreamGlobalHotkeys | null;
  sceneSwitchHotkeyDraft: Record<string, string>;
  sourceVisibilityHotkeyDraft: Record<string, string>;
  hotkeyError: string;
  hotkeysWorking: boolean;
  onCaptureHotkey: (action: StreamHotkeyAction, event: ReactKeyboardEvent<HTMLInputElement>) => void;
  onCaptureSceneSwitchHotkey: (sceneId: string, event: ReactKeyboardEvent<HTMLInputElement>) => void;
  onCaptureSourceVisibilityHotkey: (sourceId: string, event: ReactKeyboardEvent<HTMLInputElement>) => void;
  onApply: () => void;
}


const REPLAY_BUFFER_OPTIONS = [5, 15, 30, 60];

const RECORDING_CONTAINER_OPTIONS: ReadonlyArray<{ value: RecordingContainer; label: string }> = [
  { value: 'mkv', label: 'Matroska (.mkv)' },
  { value: 'mp4', label: 'MPEG-4 (.mp4)' },
  { value: 'webm', label: 'WebM (.webm)' },
];

const FILENAME_TOKENS: ReadonlyArray<{ token: string; meaning: string }> = [
  { token: '%CCYY', meaning: 'Year' },
  { token: '%MM', meaning: 'Month' },
  { token: '%DD', meaning: 'Day' },
  { token: '%hh', meaning: 'Hour' },
  { token: '%mm', meaning: 'Minute' },
  { token: '%ss', meaning: 'Second' },
];

/** Sentinel so the Select never has to represent "system default" as an empty string. */
const DEFAULT_MONITORING_DEVICE = '__default__';


export function GeneralPage({ seconds, disabled, onChange }: { seconds: number; disabled: boolean; onChange: (seconds: number) => void }) {
  return (
    <div className="settings-page">
      <div className="popover-heading"><strong>Replay Buffer</strong></div>
      <Select
        label="Replay buffer duration"
        value={String(seconds)}
        disabled={disabled}
        onValueChange={(value) => onChange(Number(value))}
        options={REPLAY_BUFFER_OPTIONS.map((value) => ({ value: String(value), label: `${value} seconds` }))}
      />
    </div>
  );
}

export function StreamPage({
  settings,
  locked,
  saveError,
  onChangeService,
  onUpdate,
  onUpdateYoutube,
}: {
  settings: StreamServiceSettings;
  locked: boolean;
  saveError: string | null;
  onChangeService: (service: StreamServiceId) => void;
  onUpdate: (patch: Partial<StreamServiceSettings>) => void;
  onUpdateYoutube: (patch: Partial<YouTubeBroadcastDraft>) => void;
}) {
  const preset = getStreamService(settings.service);
  const validationMessage = validateStreamServiceSettings(settings);
  return (
    <fieldset className="settings-page settings-stream-fields" disabled={locked} aria-label="Streaming destinations">
      {locked && <Banner tone="info" size="sm">Streaming destinations are locked during setup or output.</Banner>}
      <div className="popover-heading"><strong>Service</strong></div>
      <Select
        label="Service"
        value={settings.service}
        onValueChange={onChangeService}
        options={STREAM_SERVICES.map((service) => ({ value: service.id, label: service.label }))}
      />
      {settings.service === 'custom' ? (
        <TextField label="Server URL" placeholder="RTMP(S), srt://, or rist:// URL" value={settings.customServer} onValueChange={(customServer) => onUpdate({ customServer })} />
      ) : (
        <Select
          label="Server"
          value={settings.serverId}
          onValueChange={(serverId) => onUpdate({ serverId })}
          options={preset.servers.map((server) => ({ value: server.id, label: server.label }))}
        />
      )}
      <StreamKeyField label={preset.keyLabel} value={settings.streamKey} onValueChange={(streamKey) => onUpdate({ streamKey })} />
      {validationMessage && <Banner tone="warning" size="sm">{validationMessage}</Banner>}
      {saveError && <Banner tone="error" size="sm">{saveError}</Banner>}
      {settings.service === 'youtube' && (
        <>
          <div className="popover-heading video-heading"><strong>Broadcast</strong></div>
          <TextField label="Title" maxLength={100} value={settings.youtube.title} onValueChange={(title) => onUpdateYoutube({ title })} />
          <Textarea label="Description" rows={3} maxLength={5000} value={settings.youtube.description} onValueChange={(description) => onUpdateYoutube({ description })} />
          <Field label="Privacy">
            <SegmentedControl
              label="Broadcast privacy"
              value={settings.youtube.privacy}
              onValueChange={(value) => {
                const next = Array.isArray(value) ? value[0] : value;
                if (next) onUpdateYoutube({ privacy: next as YouTubePrivacy });
              }}
            >
              <SegmentedControl.Label value="public">Public</SegmentedControl.Label>
              <SegmentedControl.Label value="unlisted">Unlisted</SegmentedControl.Label>
              <SegmentedControl.Label value="private">Private</SegmentedControl.Label>
            </SegmentedControl>
          </Field>
        </>
      )}
    </fieldset>
  );
}

export function OutputPage({
  output,
  errors,
  updateOutput,
  recording,
  updateRecordingPreferences,
  filenameFormat,
  recordingLocked,
  replayBufferStartedAt,
  videoEncoderOptions,
  systemVideoEncoder,
  platform,
}: {
  output: StreamOutputConfiguration;
  errors: SettingsDraftErrors;
  updateOutput: (patch: Partial<StreamOutputConfiguration>) => void;
  recording: RecordingPreferencesBundle;
  updateRecordingPreferences: (patch: Partial<StreamRecordingPreferences>) => void;
  filenameFormat: string;
  recordingLocked: boolean;
  replayBufferStartedAt: number | null;
  videoEncoderOptions: ReadonlyArray<{ value: VideoEncoderFamily; label: string }>;
  systemVideoEncoder: VideoEncoderFamily | null;
  platform: StreamPlatform;
}) {
  const hardwareLabel = hardwareEncodingLabelForPlatform(platform);
  const mp4Locked = output.recordingContainer !== 'mp4' || recordingLocked;
  return (
    <div className="settings-page">
      <div className="popover-heading"><strong>Streaming</strong></div>
      <div className="settings-field-grid">
        <NumberField label="Video bitrate" suffix="kb/s" min={250} max={50000} step={250} disabled={output.streamRateControl === 'quality'} value={output.streamVideoBitrateKbps} onValueChange={(streamVideoBitrateKbps) => updateOutput({ streamVideoBitrateKbps })} error={errors.streamVideoBitrateKbps} />
        <NumberField label="Audio bitrate" suffix="kb/s" min={32} max={320} step={16} value={output.streamAudioBitrateKbps} onValueChange={(streamAudioBitrateKbps) => updateOutput({ streamAudioBitrateKbps })} error={errors.streamAudioBitrateKbps} />
      </div>
      <Select
        label="Audio track"
        value={String(output.streamAudioTrack)}
        onValueChange={(value) => updateOutput({ streamAudioTrack: Number(value) as AudioTrack })}
        options={AUDIO_TRACKS.map((track) => ({ value: String(track), label: `Track ${track}` }))}
      />
      <Select
        label="Video encoder"
        value={output.streamVideoEncoder}
        onValueChange={(value) => updateOutput({ streamVideoEncoder: value, streamRateControl: normalizeVideoRateControl(value, output.streamRateControl) })}
        options={videoEncoderOptions}
        error={errors.streamVideoEncoder}
      />
      <Select
        label="Rate control"
        value={output.streamRateControl}
        onValueChange={(value) => updateOutput({ streamRateControl: value })}
        options={VIDEO_RATE_CONTROL_OPTIONS.filter((option) => getVideoEncoderRateControlModes(output.streamVideoEncoder).includes(option.value))}
      />
      <Slider label="Encoder quality" showValue min={0} max={100} disabled={output.streamVideoEncoder === 'libopenh264'} value={output.streamEncoderQuality} onValueChange={(streamEncoderQuality) => updateOutput({ streamEncoderQuality })} />
      <NumberField label="Keyframe interval" suffix="s" min={1} max={10} step={1} value={output.streamKeyframeIntervalSeconds} onValueChange={(streamKeyframeIntervalSeconds) => updateOutput({ streamKeyframeIntervalSeconds })} error={errors.streamKeyframeIntervalSeconds} />
      <div className="settings-toggle-row">
        <Switch checked={output.streamHardwareEncoding} disabled={output.streamVideoEncoder !== systemVideoEncoder} onCheckedChange={(checked) => updateOutput({ streamHardwareEncoding: checked })} label={hardwareLabel} />
        <span>{hardwareLabel}</span>
      </div>

      <div className="popover-heading video-heading"><strong>Recording</strong></div>
      <TextField
        label="Recording folder"
        readOnly
        value={recording.recordingPreferences.directory || 'Videos'}
        onValueChange={() => {}}
        trailing={
          <>
            <Button size="xs" variant="ghost" onClick={recording.onChooseDirectory}>Browse</Button>
            <Button size="xs" variant="ghost" onClick={recording.onUseDefaultDirectory}>Default</Button>
          </>
        }
      />
      <TextField label="Filename format" maxLength={120} value={filenameFormat} onValueChange={(value) => updateRecordingPreferences({ filenameFormat: value })} error={errors.recordingFilenameFormat} />
      {recording.recordingPreferencesError && <Banner tone="error" size="sm">{recording.recordingPreferencesError}</Banner>}
      <details className="filter-details settings-audio-tracks">
        <summary>Recording audio tracks</summary>
        <div className="audio-track-grid">
          {AUDIO_TRACKS.map((track) => (
            <Checkbox
              key={track}
              label={`Track ${track}`}
              checked={output.recordingAudioTracks.includes(track)}
              disabled={recordingLocked || replayBufferStartedAt !== null}
              onCheckedChange={(checked) => updateOutput({
                recordingAudioTracks: checked
                  ? [...new Set([...output.recordingAudioTracks, track])].sort((left, right) => left - right)
                  : output.recordingAudioTracks.filter((value) => value !== track),
              })}
            />
          ))}
        </div>
      </details>
      <div className="settings-field-grid">
        <NumberField label="Recording video bitrate" suffix="kb/s" min={500} max={50000} step={500} disabled={output.recordingContainer === 'mp4' && output.recordingRateControl === 'quality'} value={output.recordingVideoBitrateKbps} onValueChange={(recordingVideoBitrateKbps) => updateOutput({ recordingVideoBitrateKbps })} error={errors.recordingVideoBitrateKbps} />
        <NumberField label="Audio bitrate per track" suffix="kb/s" min={32} max={320} step={16} value={output.recordingAudioBitrateKbps} onValueChange={(recordingAudioBitrateKbps) => updateOutput({ recordingAudioBitrateKbps })} error={errors.recordingAudioBitrateKbps} />
      </div>
      <Select label="Recording format" value={output.recordingContainer} disabled={recordingLocked} onValueChange={(value) => updateOutput({ recordingContainer: value })} options={RECORDING_CONTAINER_OPTIONS} />
      <Select
        label="MP4 encoder"
        value={output.recordingVideoEncoder}
        disabled={mp4Locked}
        onValueChange={(value) => updateOutput({ recordingVideoEncoder: value, recordingRateControl: normalizeVideoRateControl(value, output.recordingRateControl) })}
        options={videoEncoderOptions}
        error={errors.recordingVideoEncoder}
      />
      <Select
        label="MP4 rate control"
        value={output.recordingRateControl}
        disabled={mp4Locked}
        onValueChange={(value) => updateOutput({ recordingRateControl: value })}
        options={VIDEO_RATE_CONTROL_OPTIONS.filter((option) => getVideoEncoderRateControlModes(output.recordingVideoEncoder).includes(option.value))}
      />
      <Slider label="MP4 encoder quality" showValue min={0} max={100} disabled={mp4Locked || output.recordingVideoEncoder === 'libopenh264'} value={output.recordingEncoderQuality} onValueChange={(recordingEncoderQuality) => updateOutput({ recordingEncoderQuality })} />
      <NumberField label="MP4 keyframe interval" suffix="s" min={1} max={10} step={1} disabled={mp4Locked} value={output.recordingKeyframeIntervalSeconds} onValueChange={(recordingKeyframeIntervalSeconds) => updateOutput({ recordingKeyframeIntervalSeconds })} error={errors.recordingKeyframeIntervalSeconds} />
      <div className="settings-toggle-row">
        <Switch
          checked={output.recordingHardwareEncoding}
          disabled={mp4Locked || output.recordingVideoEncoder !== systemVideoEncoder}
          onCheckedChange={(checked) => updateOutput({ recordingHardwareEncoding: checked })}
          label="MP4 hardware encoding"
        />
        <span>MP4 hardware encoding</span>
      </div>
    </div>
  );
}

export function AudioPage({ audio, monitoringDeviceId, updateAudio }: { audio: AudioSettingsBundle; monitoringDeviceId: string; updateAudio: (patch: Partial<StreamAudioSettings>) => void }) {
  const savedDeviceMissing = monitoringDeviceId !== '' && !audio.audioOutputDevices.some((device) => device.deviceId === monitoringDeviceId);
  return (
    <div className="settings-page">
      <div className="popover-heading"><strong>Monitoring</strong></div>
      <Select
        label="Monitoring device"
        disabled={!audio.monitorDeviceSelectionSupported}
        value={monitoringDeviceId === '' ? DEFAULT_MONITORING_DEVICE : monitoringDeviceId}
        onValueChange={(value) => updateAudio({ monitoringDeviceId: value === DEFAULT_MONITORING_DEVICE ? '' : value })}
        options={[
          { value: DEFAULT_MONITORING_DEVICE, label: 'System Default' },
          ...(savedDeviceMissing ? [{ value: monitoringDeviceId, label: 'Saved device unavailable' }] : []),
          ...audio.audioOutputDevices.map((device) => ({ value: device.deviceId, label: device.label })),
        ]}
      />
      {audio.audioSettingsError && <Banner tone="error" size="sm">{audio.audioSettingsError}</Banner>}
      {!audio.monitorDeviceSelectionSupported && <Banner tone="warning" size="sm">Audio output device selection is unavailable.</Banner>}
    </div>
  );
}

export function VideoPage({ output, errors, updateOutput }: { output: StreamOutputConfiguration; errors: SettingsDraftErrors; updateOutput: (patch: Partial<StreamOutputConfiguration>) => void }) {
  return (
    <div className="settings-page">
      <div className="popover-heading"><strong>Canvas</strong></div>
      <div className="settings-field-grid">
        <NumberField label="Base (Canvas) width" suffix="px" min={320} max={16384} step={1} value={output.baseWidth} onValueChange={(baseWidth) => updateOutput({ baseWidth })} error={errors.baseWidth} />
        <NumberField label="Base (Canvas) height" suffix="px" min={180} max={16384} step={1} value={output.baseHeight} onValueChange={(baseHeight) => updateOutput({ baseHeight })} error={errors.baseHeight} />
        <NumberField label="Output (Scaled) width" suffix="px" min={SCALED_OUTPUT_LIMITS.minWidth} max={SCALED_OUTPUT_LIMITS.maxWidth} step={2} value={output.width} onValueChange={(width) => updateOutput({ width })} error={errors.width} />
        <NumberField label="Output (Scaled) height" suffix="px" min={SCALED_OUTPUT_LIMITS.minHeight} max={SCALED_OUTPUT_LIMITS.maxHeight} step={2} value={output.height} onValueChange={(height) => updateOutput({ height })} error={errors.height} />
      </div>
      <NumberField label="Frame rate" suffix="FPS" min={1} max={240} step={0.01} value={output.frameRate} onValueChange={(frameRate) => updateOutput({ frameRate })} error={errors.frameRate} />
    </div>
  );
}

// Hotkey fields are read-only capture surfaces: keys are recorded through onKeyDown, never typed.
const noop = (): void => undefined;

export function HotkeysPage({ project, hotkeys }: { project: StreamProject; hotkeys: HotkeysDraftBundle }) {
  const globalRows: ReadonlyArray<{ action: keyof StreamGlobalHotkeys; label: string; ariaLabel: string }> = [
    { action: 'toggleStreaming', label: 'Toggle streaming', ariaLabel: 'Toggle streaming shortcut' },
    { action: 'toggleRecording', label: 'Toggle recording', ariaLabel: 'Toggle recording shortcut' },
    { action: 'toggleReplayBuffer', label: 'Toggle replay buffer', ariaLabel: 'Toggle replay buffer shortcut' },
    { action: 'saveReplay', label: 'Save replay', ariaLabel: 'Save replay shortcut' },
  ];
  return (
    <div className="settings-page">
      <div className="popover-heading"><strong>Global Hotkeys</strong></div>
      {globalRows.map((row) => (
        <TextField key={row.action} size="sm" label={row.label} aria-label={row.ariaLabel} readOnly value={hotkeys.hotkeyDraft?.[row.action] ?? project.hotkeys[row.action]} onValueChange={noop} onKeyDown={(event) => hotkeys.onCaptureHotkey(row.action, event)} />
      ))}
      <div className="popover-heading video-heading"><strong>Scene Switches</strong></div>
      {project.scenes.map((scene) => (
        <TextField key={scene.id} size="sm" label={scene.name} aria-label={`Switch to ${scene.name} shortcut`} readOnly value={hotkeys.sceneSwitchHotkeyDraft[scene.id] ?? ''} onValueChange={noop} onKeyDown={(event) => hotkeys.onCaptureSceneSwitchHotkey(scene.id, event)} />
      ))}
      <div className="popover-heading video-heading"><strong>Source Visibility</strong></div>
      {project.scenes.flatMap((scene) => flattenSourceNodes(scene.sources).map((source) => (
        <TextField key={source.id} size="sm" label={`${scene.name} · ${source.name}`} aria-label={`Toggle visibility for ${source.name} in ${scene.name} shortcut`} readOnly value={hotkeys.sourceVisibilityHotkeyDraft[source.id] ?? ''} onValueChange={noop} onKeyDown={(event) => hotkeys.onCaptureSourceVisibilityHotkey(source.id, event)} />
      )))}
      {hotkeys.hotkeyError && <Banner tone="error" size="sm">{hotkeys.hotkeyError}</Banner>}
      <Button size="sm" variant="tinted" fullWidth disabled={hotkeys.hotkeysWorking || !hotkeys.hotkeyDraft} onClick={hotkeys.onApply}>{hotkeys.hotkeysWorking ? 'Applying…' : 'Apply Hotkeys'}</Button>
    </div>
  );
}

export function AdvancedPage({ onRemuxRecording }: { onRemuxRecording?: () => void }) {
  return (
    <div className="settings-page">
      <div className="popover-heading"><strong>Recordings</strong></div>
      <Button size="sm" variant="default" disabled={!onRemuxRecording} onClick={() => onRemuxRecording?.()}>Convert to MP4…</Button>
      <p className="settings-supporting-copy">Repackages MKV or WebM without re-encoding. The original file stays intact.</p>
      <details className="filter-details settings-token-details">
        <summary>Filename tokens</summary>
        <dl className="settings-token-legend">
          {FILENAME_TOKENS.map(({ token, meaning }) => (
            <div key={token} className="settings-token-row"><dt>{token}</dt><dd>{meaning}</dd></div>
          ))}
        </dl>
      </details>
    </div>
  );
}
