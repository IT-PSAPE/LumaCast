import { type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type SetStateAction } from 'react';
import { Banner, Checkbox, Field, NumberField, Button, SegmentedControl, Select, Slider, Switch, TextField, Textarea } from '@lumacast/ui';
import type { AudioOutputDeviceOption } from '../audio/audio-output-devices';
import { SCALED_OUTPUT_LIMITS } from '../canvas/output-scaling';
import { flattenSourceNodes, AUDIO_TRACKS, getVideoEncoderRateControlModes, normalizeVideoRateControl, VIDEO_RATE_CONTROL_OPTIONS, type AudioTrack, type RecordingContainer, type StreamAudioSettings, type StreamGlobalHotkeys, type StreamHotkeyAction, type StreamOutputConfiguration, type StreamProject, type StreamRecordingPreferences, type StreamServiceSettings, type VideoEncoderFamily, type YouTubeBroadcastDraft, type YouTubePrivacy, hardwareEncodingLabelForPlatform, type StreamPlatform, getStreamService, getStreamKey, updateStreamServiceSettings, STREAM_SERVICES, validateStreamServiceSettings, type StreamServiceId } from '@lumacast/stream-model';
import { type SettingsDraftErrors } from './settings-draft';
import { StreamKeyField } from './stream-key-field';
import { CustomServerField } from './custom-server-field';
import { LegacyStreamKeyNotice } from './legacy-stream-key-notice';
import type { YouTubeChannel, ZoomChannel } from '../features/channels';
import './settings-dialog.css';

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


function ReplayBufferFields({ seconds, disabled, onChange }: { seconds: number; disabled: boolean; onChange: (seconds: number) => void }) {
  return (
    <>
      <div className="popover-heading video-heading"><strong>Replay buffer</strong></div>
      <Field disabled={disabled}>
        <Field.Label>Length</Field.Label>
        <Select
          value={String(seconds)}
          disabled={disabled}
          onValueChange={(value) => onChange(Number(value))}
        >
          {REPLAY_BUFFER_OPTIONS.map((value) => <Select.Option key={String(value)} value={String(value)}>{`${value} seconds`}</Select.Option>)}
        </Select>
      </Field>
    </>
  );
}

export function GeneralPage({ seconds, disabled, onChange }: { seconds: number; disabled: boolean; onChange: (seconds: number) => void }) {
  return (
    <div className="settings-page">
      <div className="popover-heading"><strong>Replay Buffer</strong></div>
      <Field disabled={disabled}>
        <Field.Label>Replay buffer duration</Field.Label>
        <Select
          value={String(seconds)}
          disabled={disabled}
          onValueChange={(value) => onChange(Number(value))}
        >
          {REPLAY_BUFFER_OPTIONS.map((value) => <Select.Option key={String(value)} value={String(value)}>{`${value} seconds`}</Select.Option>)}
        </Select>
      </Field>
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
      <Field>
        <Field.Label>Service</Field.Label>
        <Select
          value={settings.service}
          onValueChange={onChangeService}
        >
          {STREAM_SERVICES.map((service) => <Select.Option key={service.id} value={service.id}>{service.label}</Select.Option>)}
        </Select>
      </Field>
      {settings.service === 'custom' ? (
        <CustomServerField value={settings.customServer} onValueChange={(customServer) => onUpdate({ customServer })} />
      ) : (
        <Field>
          <Field.Label>Server</Field.Label>
          <Select
            value={settings.serverId}
            onValueChange={(serverId) => onUpdate({ serverId })}
          >
            {preset.servers.map((server) => <Select.Option key={server.id} value={server.id}>{server.label}</Select.Option>)}
          </Select>
        </Field>
      )}
      <StreamKeyField label={preset.keyLabel} value={getStreamKey(settings)} onValueChange={(streamKey) => onUpdate({ streamKey })} />
      {settings.legacyKeyNeedsReentry
        ? <LegacyStreamKeyNotice onDiscard={() => onUpdate({ legacyKeyNeedsReentry: false })} />
        : validationMessage && <Banner tone="warning" size="sm">{validationMessage}</Banner>}
      {saveError && <Banner tone="error" size="sm">{saveError}</Banner>}
      {settings.service === 'youtube' && (
        <>
          <div className="popover-heading video-heading"><strong>Broadcast</strong></div>
          <Field>
            <Field.Label>Title</Field.Label>
            <TextField
              maxLength={100}
              value={settings.youtube.title}
              onValueChange={(title) => onUpdateYoutube({ title })}
            />
          </Field>
          <Field>
            <Field.Label>Description</Field.Label>
            <Textarea
              rows={3}
              maxLength={5000}
              value={settings.youtube.description}
              onValueChange={(description) => onUpdateYoutube({ description })}
            />
          </Field>
          <Field>
            <Field.Label>Privacy</Field.Label>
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

export interface EncodingSectionProps {
  output: StreamOutputConfiguration;
  errors: SettingsDraftErrors;
  updateOutput: (patch: Partial<StreamOutputConfiguration>) => void;
  videoEncoderOptions: ReadonlyArray<{ value: VideoEncoderFamily; label: string }>;
  systemVideoEncoder: VideoEncoderFamily | null;
  platform: StreamPlatform;
}

export interface RecordingSectionProps {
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
}

/** Streaming bitrate, encoder and keyframe fields, without a page wrapper so a page can compose them. */
function EncodingSection({ output, errors, updateOutput, videoEncoderOptions, systemVideoEncoder, platform }: EncodingSectionProps) {
  const hardwareLabel = hardwareEncodingLabelForPlatform(platform);
  return (
    <>
      <div className="popover-heading"><strong>Streaming</strong></div>
      <div className="settings-field-grid">
        <Field
          disabled={output.streamRateControl === 'quality'}
          invalid={Boolean(errors.streamVideoBitrateKbps)}
        >
          <Field.Label>Video bitrate</Field.Label>
          <NumberField
            min={250}
            max={50000}
            step={250}
            disabled={output.streamRateControl === 'quality'}
            value={output.streamVideoBitrateKbps}
            onValueChange={(streamVideoBitrateKbps) => updateOutput({ streamVideoBitrateKbps })}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">kb/s</span>
          </NumberField>
          {errors.streamVideoBitrateKbps ? <Field.Error>{errors.streamVideoBitrateKbps}</Field.Error> : null}
        </Field>
        <Field invalid={Boolean(errors.streamAudioBitrateKbps)}>
          <Field.Label>Audio bitrate</Field.Label>
          <NumberField
            min={32}
            max={320}
            step={16}
            value={output.streamAudioBitrateKbps}
            onValueChange={(streamAudioBitrateKbps) => updateOutput({ streamAudioBitrateKbps })}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">kb/s</span>
          </NumberField>
          {errors.streamAudioBitrateKbps ? <Field.Error>{errors.streamAudioBitrateKbps}</Field.Error> : null}
        </Field>
      </div>
      <Field>
        <Field.Label>Audio track</Field.Label>
        <Select
          value={String(output.streamAudioTrack)}
          onValueChange={(value) => updateOutput({ streamAudioTrack: Number(value) as AudioTrack })}
        >
          {AUDIO_TRACKS.map((track) => <Select.Option key={String(track)} value={String(track)}>{`Track ${track}`}</Select.Option>)}
        </Select>
      </Field>
      <Field invalid={Boolean(errors.streamVideoEncoder)}>
        <Field.Label>Video encoder</Field.Label>
        <Select
          value={output.streamVideoEncoder}
          onValueChange={(value) => updateOutput({ streamVideoEncoder: value, streamRateControl: normalizeVideoRateControl(value, output.streamRateControl) })}
        >
          {videoEncoderOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
        {errors.streamVideoEncoder ? <Field.Error>{errors.streamVideoEncoder}</Field.Error> : null}
      </Field>
      <Field>
        <Field.Label>Rate control</Field.Label>
        <Select
          value={output.streamRateControl}
          onValueChange={(value) => updateOutput({ streamRateControl: value })}
        >
          {VIDEO_RATE_CONTROL_OPTIONS.filter((option) => getVideoEncoderRateControlModes(output.streamVideoEncoder).includes(option.value)).map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
      <Field disabled={output.streamVideoEncoder === 'libopenh264'}>
        <Field.Label>Encoder quality</Field.Label>
        <Slider
          min={0}
          max={100}
          disabled={output.streamVideoEncoder === 'libopenh264'}
          value={output.streamEncoderQuality}
          onValueChange={(streamEncoderQuality) => updateOutput({ streamEncoderQuality })}
        >
          <Slider.Value>{output.streamEncoderQuality}</Slider.Value>
        </Slider>
      </Field>
      <Field invalid={Boolean(errors.streamKeyframeIntervalSeconds)}>
        <Field.Label>Keyframe interval</Field.Label>
        <NumberField
          min={1}
          max={10}
          step={1}
          value={output.streamKeyframeIntervalSeconds}
          onValueChange={(streamKeyframeIntervalSeconds) => updateOutput({ streamKeyframeIntervalSeconds })}
        >
          <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">s</span>
        </NumberField>
        {errors.streamKeyframeIntervalSeconds ? <Field.Error>{errors.streamKeyframeIntervalSeconds}</Field.Error> : null}
      </Field>
      <Field className="settings-toggle-row" labelPlacement="inline" disabled={output.streamVideoEncoder !== systemVideoEncoder}>
        <Switch checked={output.streamHardwareEncoding} onCheckedChange={(checked) => updateOutput({ streamHardwareEncoding: checked })} />
        <Field.Label>{hardwareLabel}</Field.Label>
      </Field>
    </>
  );
}

/** Recording folder, filename, tracks, bitrate and MP4 encoder fields, without a page wrapper so a page can compose them. */
function RecordingSection({ output, errors, updateOutput, recording, updateRecordingPreferences, filenameFormat, recordingLocked, replayBufferStartedAt, videoEncoderOptions, systemVideoEncoder }: RecordingSectionProps) {
  const mp4Locked = output.recordingContainer !== 'mp4' || recordingLocked;
  return (
    <>
      <div className="popover-heading video-heading"><strong>Recording</strong></div>
      <Field>
        <Field.Label>Recording folder</Field.Label>
        <TextField
          readOnly
          value={recording.recordingPreferences.directory || 'Videos'}
          onValueChange={() => {}}
        >
          <>
            <Button size="sm" variant="ghost" onClick={recording.onChooseDirectory}>Browse</Button>
            <Button size="sm" variant="ghost" onClick={recording.onUseDefaultDirectory}>Default</Button>
          </>
        </TextField>
      </Field>
      <Field invalid={Boolean(errors.recordingFilenameFormat)}>
        <Field.Label>Filename format</Field.Label>
        <TextField
          maxLength={120}
          value={filenameFormat}
          onValueChange={(value) => updateRecordingPreferences({ filenameFormat: value })}
        />
        {errors.recordingFilenameFormat ? <Field.Error>{errors.recordingFilenameFormat}</Field.Error> : null}
      </Field>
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
        <Field
          disabled={output.recordingContainer === 'mp4' && output.recordingRateControl === 'quality'}
          invalid={Boolean(errors.recordingVideoBitrateKbps)}
        >
          <Field.Label>Recording video bitrate</Field.Label>
          <NumberField
            min={500}
            max={50000}
            step={500}
            disabled={output.recordingContainer === 'mp4' && output.recordingRateControl === 'quality'}
            value={output.recordingVideoBitrateKbps}
            onValueChange={(recordingVideoBitrateKbps) => updateOutput({ recordingVideoBitrateKbps })}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">kb/s</span>
          </NumberField>
          {errors.recordingVideoBitrateKbps ? <Field.Error>{errors.recordingVideoBitrateKbps}</Field.Error> : null}
        </Field>
        <Field invalid={Boolean(errors.recordingAudioBitrateKbps)}>
          <Field.Label>Audio bitrate per track</Field.Label>
          <NumberField
            min={32}
            max={320}
            step={16}
            value={output.recordingAudioBitrateKbps}
            onValueChange={(recordingAudioBitrateKbps) => updateOutput({ recordingAudioBitrateKbps })}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">kb/s</span>
          </NumberField>
          {errors.recordingAudioBitrateKbps ? <Field.Error>{errors.recordingAudioBitrateKbps}</Field.Error> : null}
        </Field>
      </div>
      <Field disabled={recordingLocked}>
        <Field.Label>Recording format</Field.Label>
        <Select
          value={output.recordingContainer}
          disabled={recordingLocked}
          onValueChange={(value) => updateOutput({ recordingContainer: value })}
        >
          {RECORDING_CONTAINER_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
      <Field disabled={mp4Locked} invalid={Boolean(errors.recordingVideoEncoder)}>
        <Field.Label>MP4 encoder</Field.Label>
        <Select
          value={output.recordingVideoEncoder}
          disabled={mp4Locked}
          onValueChange={(value) => updateOutput({ recordingVideoEncoder: value, recordingRateControl: normalizeVideoRateControl(value, output.recordingRateControl) })}
        >
          {videoEncoderOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
        {errors.recordingVideoEncoder ? <Field.Error>{errors.recordingVideoEncoder}</Field.Error> : null}
      </Field>
      <Field disabled={mp4Locked}>
        <Field.Label>MP4 rate control</Field.Label>
        <Select
          value={output.recordingRateControl}
          disabled={mp4Locked}
          onValueChange={(value) => updateOutput({ recordingRateControl: value })}
        >
          {VIDEO_RATE_CONTROL_OPTIONS.filter((option) => getVideoEncoderRateControlModes(output.recordingVideoEncoder).includes(option.value)).map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
      <Field disabled={mp4Locked || output.recordingVideoEncoder === 'libopenh264'}>
        <Field.Label>MP4 encoder quality</Field.Label>
        <Slider
          min={0}
          max={100}
          disabled={mp4Locked || output.recordingVideoEncoder === 'libopenh264'}
          value={output.recordingEncoderQuality}
          onValueChange={(recordingEncoderQuality) => updateOutput({ recordingEncoderQuality })}
        >
          <Slider.Value>{output.recordingEncoderQuality}</Slider.Value>
        </Slider>
      </Field>
      <Field disabled={mp4Locked} invalid={Boolean(errors.recordingKeyframeIntervalSeconds)}>
        <Field.Label>MP4 keyframe interval</Field.Label>
        <NumberField
          min={1}
          max={10}
          step={1}
          disabled={mp4Locked}
          value={output.recordingKeyframeIntervalSeconds}
          onValueChange={(recordingKeyframeIntervalSeconds) => updateOutput({ recordingKeyframeIntervalSeconds })}
        >
          <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">s</span>
        </NumberField>
        {errors.recordingKeyframeIntervalSeconds ? <Field.Error>{errors.recordingKeyframeIntervalSeconds}</Field.Error> : null}
      </Field>
      <Field className="settings-toggle-row" labelPlacement="inline" disabled={mp4Locked || output.recordingVideoEncoder !== systemVideoEncoder}>
        <Switch
          checked={output.recordingHardwareEncoding}
          onCheckedChange={(checked) => updateOutput({ recordingHardwareEncoding: checked })}
        />
        <Field.Label>MP4 hardware encoding</Field.Label>
      </Field>
    </>
  );
}

/** The streaming encoder settings as a page. */
export function EncodingPage(props: EncodingSectionProps) {
  return <div className="settings-page"><EncodingSection {...props} /></div>;
}

/** Recording settings as a page, with the replay buffer length when a caller gives it. */
export function RecordingPage({ replay, ...props }: RecordingSectionProps & { replay?: { seconds: number; disabled: boolean; onChange: (seconds: number) => void } }) {
  return (
    <div className="settings-page">
      <RecordingSection {...props} />
      {replay ? <ReplayBufferFields seconds={replay.seconds} disabled={replay.disabled} onChange={replay.onChange} /> : null}
    </div>
  );
}

/** LumaStream's Output tab: the encoder and recording sections on one page. */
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
}: EncodingSectionProps & RecordingSectionProps) {
  return (
    <div className="settings-page">
      <EncodingSection output={output} errors={errors} updateOutput={updateOutput} videoEncoderOptions={videoEncoderOptions} systemVideoEncoder={systemVideoEncoder} platform={platform} />
      <RecordingSection
        output={output}
        errors={errors}
        updateOutput={updateOutput}
        recording={recording}
        updateRecordingPreferences={updateRecordingPreferences}
        filenameFormat={filenameFormat}
        recordingLocked={recordingLocked}
        replayBufferStartedAt={replayBufferStartedAt}
        videoEncoderOptions={videoEncoderOptions}
        systemVideoEncoder={systemVideoEncoder}
      />
    </div>
  );
}

export function AudioPage({ audio, monitoringDeviceId, updateAudio }: { audio: AudioSettingsBundle; monitoringDeviceId: string; updateAudio: (patch: Partial<StreamAudioSettings>) => void }) {
  const savedDeviceMissing = monitoringDeviceId !== '' && !audio.audioOutputDevices.some((device) => device.deviceId === monitoringDeviceId);
  return (
    <div className="settings-page">
      <div className="popover-heading"><strong>Monitoring</strong></div>
      <Field disabled={!audio.monitorDeviceSelectionSupported}>
        <Field.Label>Monitoring device</Field.Label>
        <Select
          disabled={!audio.monitorDeviceSelectionSupported}
          value={monitoringDeviceId === '' ? DEFAULT_MONITORING_DEVICE : monitoringDeviceId}
          onValueChange={(value) => updateAudio({ monitoringDeviceId: value === DEFAULT_MONITORING_DEVICE ? '' : value })}
        >
          {[
          { value: DEFAULT_MONITORING_DEVICE, label: 'System Default' },
          ...(savedDeviceMissing ? [{ value: monitoringDeviceId, label: 'Saved device unavailable' }] : []),
          ...audio.audioOutputDevices.map((device) => ({ value: device.deviceId, label: device.label })),
        ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
        </Select>
      </Field>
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
        <Field invalid={Boolean(errors.baseWidth)}>
          <Field.Label>Base (Canvas) width</Field.Label>
          <NumberField
            min={320}
            max={16384}
            step={1}
            value={output.baseWidth}
            onValueChange={(baseWidth) => updateOutput({ baseWidth })}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">px</span>
          </NumberField>
          {errors.baseWidth ? <Field.Error>{errors.baseWidth}</Field.Error> : null}
        </Field>
        <Field invalid={Boolean(errors.baseHeight)}>
          <Field.Label>Base (Canvas) height</Field.Label>
          <NumberField
            min={180}
            max={16384}
            step={1}
            value={output.baseHeight}
            onValueChange={(baseHeight) => updateOutput({ baseHeight })}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">px</span>
          </NumberField>
          {errors.baseHeight ? <Field.Error>{errors.baseHeight}</Field.Error> : null}
        </Field>
        <Field invalid={Boolean(errors.width)}>
          <Field.Label>Output (Scaled) width</Field.Label>
          <NumberField
            min={SCALED_OUTPUT_LIMITS.minWidth}
            max={SCALED_OUTPUT_LIMITS.maxWidth}
            step={2}
            value={output.width}
            onValueChange={(width) => updateOutput({ width })}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">px</span>
          </NumberField>
          {errors.width ? <Field.Error>{errors.width}</Field.Error> : null}
        </Field>
        <Field invalid={Boolean(errors.height)}>
          <Field.Label>Output (Scaled) height</Field.Label>
          <NumberField
            min={SCALED_OUTPUT_LIMITS.minHeight}
            max={SCALED_OUTPUT_LIMITS.maxHeight}
            step={2}
            value={output.height}
            onValueChange={(height) => updateOutput({ height })}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">px</span>
          </NumberField>
          {errors.height ? <Field.Error>{errors.height}</Field.Error> : null}
        </Field>
      </div>
      <Field invalid={Boolean(errors.frameRate)}>
        <Field.Label>Frame rate</Field.Label>
        <NumberField
          min={1}
          max={240}
          step={0.01}
          value={output.frameRate}
          onValueChange={(frameRate) => updateOutput({ frameRate })}
        >
          <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">FPS</span>
        </NumberField>
        {errors.frameRate ? <Field.Error>{errors.frameRate}</Field.Error> : null}
      </Field>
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
        <Field>
          <Field.Label>{row.label}</Field.Label>
          <TextField
            key={row.action}
            size="sm"
            aria-label={row.ariaLabel}
            readOnly
            value={hotkeys.hotkeyDraft?.[row.action] ?? project.hotkeys[row.action]}
            onValueChange={noop}
            onKeyDown={(event) => hotkeys.onCaptureHotkey(row.action, event)}
          />
        </Field>
      ))}
      <div className="popover-heading video-heading"><strong>Scene Switches</strong></div>
      {project.scenes.map((scene) => (
        <Field>
          <Field.Label>{scene.name}</Field.Label>
          <TextField
            key={scene.id}
            size="sm"
            aria-label={`Switch to ${scene.name} shortcut`}
            readOnly
            value={hotkeys.sceneSwitchHotkeyDraft[scene.id] ?? ''}
            onValueChange={noop}
            onKeyDown={(event) => hotkeys.onCaptureSceneSwitchHotkey(scene.id, event)}
          />
        </Field>
      ))}
      <div className="popover-heading video-heading"><strong>Source Visibility</strong></div>
      {project.scenes.flatMap((scene) => flattenSourceNodes(scene.sources).map((source) => (
        <Field>
          <Field.Label>{`${scene.name} · ${source.name}`}</Field.Label>
          <TextField
            key={source.id}
            size="sm"
            aria-label={`Toggle visibility for ${source.name} in ${scene.name} shortcut`}
            readOnly
            value={hotkeys.sourceVisibilityHotkeyDraft[source.id] ?? ''}
            onValueChange={noop}
            onKeyDown={(event) => hotkeys.onCaptureSourceVisibilityHotkey(source.id, event)}
          />
        </Field>
      )))}
      {hotkeys.hotkeyError && <Banner tone="error" size="sm">{hotkeys.hotkeyError}</Banner>}
      <Button size="md" variant="primary" fullWidth disabled={hotkeys.hotkeysWorking || !hotkeys.hotkeyDraft} onClick={hotkeys.onApply}>{hotkeys.hotkeysWorking ? 'Applying…' : 'Apply Hotkeys'}</Button>
    </div>
  );
}

export function AdvancedPage({ onRemuxRecording }: { onRemuxRecording?: () => void }) {
  return (
    <div className="settings-page">
      <div className="popover-heading"><strong>Recordings</strong></div>
      <Button size="md" variant="default" disabled={!onRemuxRecording} onClick={() => onRemuxRecording?.()}>Convert to MP4…</Button>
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

function AccountRow({ label, name, hint, connected, busy, locked, onConnect, onDisconnect, error }: {
  label: string;
  name: string | null;
  hint: string;
  connected: boolean;
  busy: boolean;
  locked: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  error: string;
}) {
  return (
    <section className="settings-account flex min-w-0 flex-col gap-1" aria-label={`${label} account`}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <strong className="text-label-md text-primary">{label}</strong>
        {connected
          ? <Button size="md" disabled={busy || locked} onClick={onDisconnect}>{busy ? 'Disconnecting…' : 'Disconnect'}</Button>
          : <Button size="md" disabled={busy || locked} onClick={onConnect}>{busy ? 'Connecting…' : 'Connect'}</Button>}
      </div>
      <span className="text-label-sm text-tertiary">{connected ? name : hint}</span>
      {error && <Banner tone="error" size="sm">{error}</Banner>}
    </section>
  );
}

export interface ChannelsPageProps {
  youtube: Pick<YouTubeChannel, 'account' | 'accountBusy' | 'accountLoading' | 'settingsError' | 'selectionLocked' | 'connectAccount' | 'disconnectAccount'>;
  zoom: Pick<ZoomChannel, 'account' | 'accountBusy' | 'accountLoading' | 'accountError' | 'meetingChangesLocked' | 'connectAccount' | 'disconnectAccount'>;
  /** The draft stream-service settings; the custom server fields are unavailable without them. */
  settings: StreamServiceSettings | null;
  /** The custom server's output is running, so its fields cannot change. */
  customLocked: boolean;
  saveError: string | null;
  onUpdate: (patch: Partial<StreamServiceSettings>) => void;
}

/** Where outputs are connected: the YouTube and Zoom accounts and the custom server. */
export function ChannelsPage({ youtube, zoom, settings, customLocked, saveError, onUpdate }: ChannelsPageProps) {
  return (
    <div className="settings-page">
      <AccountRow
        label="YouTube"
        name={youtube.account?.channelTitle ?? null}
        hint="Connect an account to choose a scheduled stream."
        connected={Boolean(youtube.account)}
        busy={youtube.accountBusy || youtube.accountLoading}
        locked={youtube.selectionLocked}
        onConnect={() => void youtube.connectAccount()}
        onDisconnect={() => void youtube.disconnectAccount()}
        error={youtube.settingsError}
      />
      <AccountRow
        label="Zoom"
        name={zoom.account?.displayName ?? null}
        hint="Connect an account to choose a scheduled meeting."
        connected={Boolean(zoom.account)}
        busy={zoom.accountBusy || zoom.accountLoading}
        locked={zoom.meetingChangesLocked}
        onConnect={() => void zoom.connectAccount()}
        onDisconnect={() => void zoom.disconnectAccount()}
        error={zoom.accountError}
      />
      <div className="popover-heading video-heading"><strong>Custom server</strong></div>
      {settings ? (
        <fieldset className="settings-page settings-stream-fields" disabled={customLocked} aria-label="Custom server">
          <CustomServerField value={settings.customServer} onValueChange={(customServer) => onUpdate({ service: 'custom', customServer })} />
          <StreamKeyField label="Stream key" value={getStreamKey(updateStreamServiceSettings(settings, { service: 'custom' }))} onValueChange={(streamKey) => onUpdate({ service: 'custom', streamKey })} />
          {settings.legacyKeyNeedsReentry && <LegacyStreamKeyNotice onDiscard={() => onUpdate({ legacyKeyNeedsReentry: false })} />}
          {saveError && <Banner tone="error" size="sm">{saveError}</Banner>}
        </fieldset>
      ) : (
        <Banner tone="warning" size="sm">Stream service settings unavailable</Banner>
      )}
    </div>
  );
}
