import { useId } from 'react';
import { Field, Banner, Checkbox, Modal, NumberField, Button, Select, Slider, TextField  } from '@lumacast/ui';
import { StreamKeyField } from './stream-key-field';
import { hardwareEncodingLabelForPlatform, type StreamPlatform } from '../../shared/platform-capabilities';
import { getStreamService, STREAM_SERVICES, validateStreamServiceSettings, type StreamServiceId } from '../../shared/stream-services';
import {
  AUDIO_TRACKS,
  getVideoEncoderRateControlModes,
  normalizeVideoRateControl,
  VIDEO_RATE_CONTROL_OPTIONS,
  type AudioTrack,
  type StreamProject,
  type StreamServiceSettings,
  type VideoEncoderFamily,
} from '../../shared/desktop-api';

export interface StreamDialogProps {
  project: StreamProject;
  setProjectValue: (update: (current: StreamProject) => StreamProject) => void;
  platform: StreamPlatform;
  working: boolean;
  settings: StreamServiceSettings;
  /** Why the last settings save failed (for example the key could not be stored securely). */
  saveError?: string | null;
  onChangeSettings: (next: StreamServiceSettings) => void;
  videoEncoderOptions: ReadonlyArray<{ value: VideoEncoderFamily; label: string }>;
  systemVideoEncoder: VideoEncoderFamily | null;
  onSubmit: () => void;
  onClose: () => void;
}

export function StreamDialog({ project, setProjectValue, platform, working, settings, saveError = null, onChangeSettings, videoEncoderOptions, systemVideoEncoder, onSubmit, onClose }: StreamDialogProps) {
  const formId = useId();
  const preset = getStreamService(settings.service);
  const validationMessage = validateStreamServiceSettings(settings);

  function update(patch: Partial<StreamServiceSettings>): void {
    onChangeSettings({ ...settings, ...patch });
  }

  function updateOutput(patch: Partial<StreamProject['output']>): void {
    setProjectValue((current) => ({ ...current, output: { ...current.output, ...patch } }));
  }

  function updateService(service: StreamServiceId): void {
    const nextPreset = getStreamService(service);
    onChangeSettings({ ...settings, service, serverId: nextPreset.servers[0]?.id ?? '' });
  }

  return (
    <Modal
      open
      size="sm"
      className="stream-modal"
      onClose={onClose}
      closeDisabled={working}

    ><Modal.Header><Modal.Title>Stream settings</Modal.Title></Modal.Header>
        <form id={formId} onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
          <div className="stream-form-fields">
            <Field>
              <Field.Label>Service</Field.Label>
              <Select
                value={settings.service}
                onValueChange={updateService}
              >
                {STREAM_SERVICES.map((service) => <Select.Option key={service.id} value={service.id}>{service.label}</Select.Option>)}
              </Select>
            </Field>
            {preset.servers.length > 0 && <Field>
              <Field.Label>Server</Field.Label>
              <Select
                value={settings.serverId}
                onValueChange={(serverId) => update({ serverId })}
              >
                {preset.servers.map((server) => <Select.Option key={server.id} value={server.id}>{server.label}</Select.Option>)}
              </Select>
            </Field>}
            <StreamKeyField label={preset.keyLabel} value={settings.streamKey} onValueChange={(streamKey) => update({ streamKey })} />
            {settings.service === 'custom' && <Field>
              <Field.Label>Server URL</Field.Label>
              <TextField
                placeholder="RTMP(S) URL, srt://host:port, or rist://host:port"
                value={settings.customServer}
                onValueChange={(customServer) => update({ customServer })}
              />
            </Field>}
            {validationMessage && <Banner tone="error" size="sm">{validationMessage}</Banner>}
            {saveError && <Banner tone="error" size="sm">{saveError}</Banner>}
            <div className="stream-bitrate-grid">
              <Field disabled={project.output.streamRateControl === 'quality'}>
                <Field.Label>Video bitrate</Field.Label>
                <NumberField
                  min={250}
                  max={50000}
                  step={250}
                  disabled={project.output.streamRateControl === 'quality'}
                  value={project.output.streamVideoBitrateKbps}
                  onValueChange={(value) => updateOutput({ streamVideoBitrateKbps: Math.round(value) })}
                >
                  <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">kb/s</span>
                </NumberField>
              </Field>
              <Field>
                <Field.Label>Audio bitrate</Field.Label>
                <NumberField
                  min={32}
                  max={320}
                  step={16}
                  value={project.output.streamAudioBitrateKbps}
                  onValueChange={(value) => updateOutput({ streamAudioBitrateKbps: Math.round(value) })}
                >
                  <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">kb/s</span>
                </NumberField>
              </Field>
            </div>
            <Field>
              <Field.Label>Audio track</Field.Label>
              <Select
                value={String(project.output.streamAudioTrack)}
                onValueChange={(value) => updateOutput({ streamAudioTrack: Number(value) as AudioTrack })}
              >
                {AUDIO_TRACKS.map((track) => <Select.Option key={String(track)} value={String(track)}>{`Track ${track}`}</Select.Option>)}
              </Select>
            </Field>
            <Field>
              <Field.Label>Video encoder</Field.Label>
              <Select
                value={project.output.streamVideoEncoder}
                onValueChange={(encoder) => setProjectValue((current) => ({ ...current, output: {
                ...current.output,
                streamVideoEncoder: encoder,
                streamRateControl: normalizeVideoRateControl(encoder, current.output.streamRateControl),
              } }))}
              >
                {videoEncoderOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
            <Field>
              <Field.Label>Rate control</Field.Label>
              <Select
                value={project.output.streamRateControl}
                onValueChange={(streamRateControl) => updateOutput({ streamRateControl })}
              >
                {VIDEO_RATE_CONTROL_OPTIONS.filter((option) => getVideoEncoderRateControlModes(project.output.streamVideoEncoder).includes(option.value)).map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
            <Field disabled={project.output.streamVideoEncoder === 'libopenh264'}>
              <Field.Label>Encoder quality</Field.Label>
              <Slider
                min={0}
                max={100}
                disabled={project.output.streamVideoEncoder === 'libopenh264'}
                value={project.output.streamEncoderQuality}
                onValueChange={(streamEncoderQuality) => updateOutput({ streamEncoderQuality })}
              >
                <Slider.Value>{project.output.streamEncoderQuality}</Slider.Value>
              </Slider>
            </Field>
            <Field>
              <Field.Label>Keyframe interval</Field.Label>
              <NumberField
                min={1}
                max={10}
                step={1}
                value={project.output.streamKeyframeIntervalSeconds}
                onValueChange={(value) => updateOutput({ streamKeyframeIntervalSeconds: Math.round(value) })}
              >
                <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">s</span>
              </NumberField>
            </Field>
            <Checkbox label={hardwareEncodingLabelForPlatform(platform)} checked={project.output.streamHardwareEncoding} disabled={project.output.streamVideoEncoder !== systemVideoEncoder} onCheckedChange={(streamHardwareEncoding) => updateOutput({ streamHardwareEncoding })} />
          </div>
        </form>
          <Modal.Footer>{<>
        <span className="stream-footer-note">{project.output.width} × {project.output.height} · {project.output.frameRate} FPS</span>
        <Button size="sm" disabled={working} onClick={onClose}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" form={formId} disabled={working || validationMessage !== null}>{working ? 'Connecting…' : 'Start Streaming'}</Button>
      </>}</Modal.Footer>
    </Modal>
  );
}
