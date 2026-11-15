import { useCallback, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronUp, Pause, Play, Plus, Square, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import { Checkbox, ColorField, NumberField, Button, Section, Select, Slider, Textarea, TextField, type SelectOption } from '@lumacast/ui';
import { canReferenceScene } from '../../shared/scene-reference-graph';
import { WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE, captureAudioApplicationName, captureAudioModeForSource } from '../../shared/capture-audio';
import { supportsApplicationAudioCapture, textFontFamiliesForPlatform, type DesktopAudioCaptureMode, type StreamPlatform } from '../../shared/platform-capabilities';
import { sourceIcon, supportsSourceTransform } from '../source/source-ui';
import { getSlidePlaybackRevision, isSlidePlaybackManuallyPaused, setSourceSlideshowAutoAdvance, subscribeSlidePlayback } from '../source/slideshow';
import { explicitAudioInputDevices, type InputCaptureKind, type InputDeviceOption } from '../features/capture';
import { SourceTransformSection } from './source-transform-section';
import {
  AUDIO_TRACKS,
  CAMERA_FRAME_RATE_OPTIONS,
  CAMERA_RESOLUTION_OPTIONS,
  type AudioFilters,
  type AudioMonitoring,
  type AudioTrack,
  type CameraFrameRatePreset,
  type CaptureCursorMode,
  type ChromaKeyFilter,
  type SourceCrop,
  type SourceFilters,
  type StreamProject,
  type StreamScene,
  type StreamSource,
  type StreamTextStyle,
  defaultAudioMonitoring,
} from '../../shared/desktop-api';

/** Shared props of every colour row: compact, inline label, opaque hex. */
const COLOR_FIELD = { size: 'sm', labelPlacement: 'inline', allowAlpha: false } as const;

const CURSOR_OPTIONS: ReadonlyArray<SelectOption<CaptureCursorMode>> = [
  { value: 'always', label: 'Always' },
  { value: 'motion', label: 'Only when moving' },
  { value: 'never', label: 'Never' },
];
const HORIZONTAL_ALIGN_OPTIONS: ReadonlyArray<SelectOption<StreamTextStyle['horizontalAlignment']>> = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];
const VERTICAL_ALIGN_OPTIONS: ReadonlyArray<SelectOption<StreamTextStyle['verticalAlignment']>> = [
  { value: 'top', label: 'Top' },
  { value: 'center', label: 'Center' },
  { value: 'bottom', label: 'Bottom' },
];
const MONITORING_OPTIONS: ReadonlyArray<SelectOption<AudioMonitoring>> = [
  { value: 'off', label: 'Off' },
  { value: 'monitor-only', label: 'Monitor Only' },
  { value: 'monitor-and-output', label: 'Monitor and Output' },
];
const formatPx = (value: number): string => `${value}px`;
const formatPercent = (value: number): string => `${value}%`;
const formatDb = (value: number): string => `${value} dB`;
const formatMs = (value: number): string => `${value} ms`;
const formatRatio = (value: number): string => `${value}:1`;
const formatBalance = (value: number): string => (value < -2 ? 'Left' : value > 2 ? 'Right' : 'Center');
const clampInt = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, Math.trunc(value)));

function sourceTypeLabel(source: StreamSource): string {
  if (source.kind === 'media') return source.mediaKind === 'audio' ? 'Audio file' : 'Video file';
  return source.kind.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

function supportsChromaKey(source: StreamSource): boolean {
  return ['display', 'window', 'camera', 'image', 'slideshow', 'presentation', 'browser'].includes(source.kind)
    || (source.kind === 'media' && source.mediaKind === 'video');
}

function supportsPlaybackRestart(source: StreamSource): boolean {
  return source.kind === 'media' || source.kind === 'browser' || source.kind === 'slideshow' || source.kind === 'presentation';
}

function hasSourceConfiguration(source: StreamSource): boolean {
  return ['group', 'scene', 'camera', 'microphone', 'ndi', 'desktop-audio', 'application-audio', 'display', 'window', 'browser'].includes(source.kind);
}

export interface SourcePropertiesProps {
  onReconnectNdi?: (source: StreamSource) => void;
  source: StreamSource;
  project: StreamProject;
  activeSceneId: string;
  referenceableScenes: StreamScene[];
  platform: StreamPlatform;
  working: boolean;
  desktopAudioMode: DesktopAudioCaptureMode;
  inputDeviceOptions: Record<InputCaptureKind, InputDeviceOption[]>;
  runtimesSnapshot: ReadonlyMap<string, MediaStream>;
  mediaElements: ReadonlyMap<string, HTMLMediaElement>;
  mediaPlaybackStates: Record<string, { paused: boolean; ended: boolean }>;
  /** True when media playback controls can affect the Program resource. Defaults to true. */
  playbackInProgram?: boolean;
  textStyle: StreamTextStyle | null;
  filters: SourceFilters;
  crop: SourceCrop;
  chromaKey: ChromaKeyFilter;
  hasAudioMeter: boolean;
  onRemove: () => void;
  onUpdateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void;
  onUpdateTextStyle: (sourceId: string, update: (style: StreamTextStyle) => StreamTextStyle) => void;
  onSwitchInputDevice: (source: StreamSource, deviceId: string | undefined) => void;
  onUpdateCameraAudioSettings: (source: StreamSource, settings: Pick<StreamSource, 'captureAudioEnabled' | 'audioDeviceId'>) => void;
  onToggleDesktopCaptureAudio: (source: StreamSource, enabled: boolean) => void;
  onUpdateCameraCaptureSettings: (source: StreamSource, settings: Pick<StreamSource, 'cameraResolution' | 'cameraFrameRate'>) => void;
  onAddSystemAudioCapture: (targetSourceId?: string) => void;
  onOpenApplicationAudioPicker: (targetSourceId?: string) => void;
  onOpenCapturePicker: (kind: 'screen' | 'window' | 'audio', targetSourceId?: string) => void;
  onUpdateCaptureCursorMode: (sourceId: string, cursorMode: CaptureCursorMode) => void;
  onUpdateSourceTransform: (sourceId: string, key: keyof StreamSource['transform'], rawValue: string) => void;
  onFitSource: (source: StreamSource) => void;
  onCenterSource: (source: StreamSource) => void;
  onResetTransform: (source: StreamSource) => void;
  onTogglePlayback: (sourceId: string) => void;
  onRestartPlayback: (sourceId: string) => void;
  onStopPlayback: (sourceId: string) => void;
  onMoveSlideshowImage: (sourceId: string, index: number, direction: -1 | 1) => void;
  onRemoveSlideshowImage: (sourceId: string, index: number) => void;
  onAddSlideshowImage: (sourceId: string) => void;
  onUpdateBrowserAudio: (sourceId: string, enabled: boolean) => void;
  onUpdateSourceSettings: (sourceId: string, settings: Pick<StreamSource, 'volume' | 'muted'>) => void;
  onUpdateSourceMonitoring: (sourceId: string, audioMonitoring: AudioMonitoring) => void;
  onUpdateSourceAudioTrack: (sourceId: string, track: AudioTrack, enabled: boolean) => void;
  onUpdateSourceAudioFilters: (sourceId: string, filters: Partial<AudioFilters>) => void;
  onUpdateSourceFilters: (sourceId: string, filters: Partial<SourceFilters>) => void;
  onUpdateSourceCrop: (sourceId: string, crop: Partial<SourceCrop>) => void;
  onUpdateSourceChromaKey: (sourceId: string, chromaKey: Partial<ChromaKeyFilter>) => void;
}

function SlideshowAutoAdvance({ source, onUpdate }: { source: StreamSource; onUpdate: SourcePropertiesProps['onUpdateSource'] }) {
  const subscribe = useCallback((listener: () => void) => subscribeSlidePlayback(source, listener), [source]);
  const snapshot = useCallback(() => getSlidePlaybackRevision(source), [source]);
  useSyncExternalStore(subscribe, snapshot, () => 0);
  return <Checkbox label="Advance automatically" checked={source.slideshowAutoAdvance === true && !isSlidePlaybackManuallyPaused(source)}
    onCheckedChange={(enabled) => onUpdate(source.id, (current) => setSourceSlideshowAutoAdvance(current, enabled))} />;
}

export function SourceProperties({
  onReconnectNdi,
  source: selectedSource,
  project,
  activeSceneId,
  referenceableScenes,
  platform,
  working,
  desktopAudioMode,
  inputDeviceOptions,
  runtimesSnapshot,
  mediaElements,
  mediaPlaybackStates,
  playbackInProgram = true,
  textStyle: selectedTextStyle,
  filters: selectedFilters,
  crop: selectedCrop,
  chromaKey: selectedChromaKey,
  hasAudioMeter,
  onRemove,
  onUpdateSource: updateSource,
  onUpdateTextStyle: updateTextStyle,
  onSwitchInputDevice,
  onUpdateCameraAudioSettings,
  onToggleDesktopCaptureAudio,
  onUpdateCameraCaptureSettings,
  onAddSystemAudioCapture,
  onOpenApplicationAudioPicker,
  onOpenCapturePicker,
  onUpdateCaptureCursorMode,
  onUpdateSourceTransform,
  onFitSource: fitSource,
  onCenterSource: centerSource,
  onResetTransform,
  onTogglePlayback,
  onRestartPlayback,
  onStopPlayback,
  onMoveSlideshowImage: moveSlideshowImage,
  onRemoveSlideshowImage: removeSlideshowImage,
  onAddSlideshowImage: addSlideshowImage,
  onUpdateBrowserAudio: updateBrowserAudio,
  onUpdateSourceSettings: updateSourceSettings,
  onUpdateSourceMonitoring: updateSourceMonitoring,
  onUpdateSourceAudioTrack: updateSourceAudioTrack,
  onUpdateSourceAudioFilters: updateSourceAudioFilters,
  onUpdateSourceFilters: updateSourceFilters,
  onUpdateSourceCrop: updateSourceCrop,
  onUpdateSourceChromaKey: updateSourceChromaKey,
}: SourcePropertiesProps) {
  const af = selectedSource.audioFilters;
  const textStyle = selectedTextStyle;
  const audioSettingsVisible = hasAudioMeter || (selectedSource.kind === 'media'
    && (selectedSource.mediaKind === 'video' || selectedSource.mediaKind === 'audio'));
  const audioMonitoring = selectedSource.audioMonitoring ?? defaultAudioMonitoring(selectedSource.kind,
    selectedSource.kind === 'media' ? selectedSource.mediaKind : undefined);
  const patchTextStyle = (patch: Partial<StreamTextStyle>) => updateTextStyle(selectedSource.id, (style) => ({ ...style, ...patch }));
  const patchAudioFilters = (patch: Partial<AudioFilters>) => updateSourceAudioFilters(selectedSource.id, patch);
  const patchFilters = (patch: Partial<SourceFilters>) => updateSourceFilters(selectedSource.id, patch);
  const patchChromaKey = (patch: Partial<ChromaKeyFilter>) => updateSourceChromaKey(selectedSource.id, patch);
  const patchSource = (patch: Partial<StreamSource>) => updateSource(selectedSource.id, (source) => ({ ...source, ...patch }));
  const cropField = (side: keyof SourceCrop, label: string) => (
    <NumberField size="sm" label={label} labelPlacement="inline" suffix="px" min={0} max={16384} step={1} precision={0} value={selectedCrop[side]} onValueChange={(value) => updateSourceCrop(selectedSource.id, { [side]: clampInt(value, 0, 16384) })} />
  );
  const gateOff = !af?.noiseGate;
  const expanderOff = !af?.expander;
  const compressorOff = !af?.compressor;
  const gateOpen = af?.noiseGateOpenThresholdDb ?? -26;
  const mediaPlayback = selectedSource.kind === 'media' ? mediaPlaybackStates[selectedSource.id] : undefined;
  const programPlaybackPaused = mediaPlayback?.paused !== false || mediaPlayback?.ended === true;
  const programPlaybackToggleLabel = mediaPlayback?.ended ? 'Replay' : programPlaybackPaused ? 'Play' : 'Pause';

  return (
    <div className="source-properties">
      <div className="property-heading">
        <div className="property-heading-main">
          <span className="property-heading-icon">{sourceIcon(selectedSource.kind, selectedSource.mediaKind)}</span>
          <span className="property-heading-copy">
            <span className="property-heading-kind">{sourceTypeLabel(selectedSource)}</span>
            <strong className="property-heading-name" title={selectedSource.name}>{selectedSource.name}</strong>
          </span>
        </div>
        <Button.Icon variant="ghost" size="sm" label="Remove source" onClick={onRemove}><Trash2 /></Button.Icon>
      </div>
      {hasSourceConfiguration(selectedSource) && <Section density="compact" className="source-property-section">
        <Section.Header><Section.Title>Source</Section.Title></Section.Header>
        <Section.Body className="source-property-section-body">
      {selectedSource.kind === 'group' && <TextField size="sm" label="Group name" labelPlacement="inline" maxLength={120} commitOn="change" value={selectedSource.name} onValueChange={(name) => patchSource({ name })} />}
      {selectedSource.kind === 'scene' && <Select size="sm" label="Scene" labelPlacement="inline" value={selectedSource.referencedSceneId ?? ''} onValueChange={(sceneId) => {
        const target = project.scenes.find((scene) => scene.id === sceneId);
        if (!target || !canReferenceScene(project.scenes, activeSceneId, target.id)) return;
        patchSource({ name: target.name, referencedSceneId: target.id });
      }} options={referenceableScenes.map((scene) => ({ value: scene.id, label: scene.name }))} />}
      {(selectedSource.kind === 'camera' || selectedSource.kind === 'microphone') && <Select size="sm" label="Device" labelPlacement="inline" disabled={working} value={selectedSource.deviceId ?? ''} onValueChange={(deviceId) => onSwitchInputDevice(selectedSource, deviceId || undefined)} options={[
        ...(selectedSource.deviceId && !inputDeviceOptions[selectedSource.kind].some((device) => device.deviceId === selectedSource.deviceId) ? [{ value: selectedSource.deviceId, label: `${selectedSource.name} (Unavailable)` }] : []),
        { value: '', label: 'Default Device' },
        ...inputDeviceOptions[selectedSource.kind].map((device) => ({ value: device.deviceId, label: device.label })),
      ]} />}
      {selectedSource.kind === 'camera' && <>
        <Checkbox label="Capture audio" checked={selectedSource.captureAudioEnabled === true} disabled={working} onCheckedChange={(captureAudioEnabled) => onUpdateCameraAudioSettings(selectedSource, { captureAudioEnabled, audioDeviceId: selectedSource.audioDeviceId })} />
        {selectedSource.captureAudioEnabled === true && <Select size="sm" label="Audio input" labelPlacement="inline" disabled={working} value={selectedSource.audioDeviceId ?? ''} onValueChange={(audioDeviceId) => onUpdateCameraAudioSettings(selectedSource, { captureAudioEnabled: true, audioDeviceId: audioDeviceId || undefined })} options={[
          ...(selectedSource.audioDeviceId && !inputDeviceOptions.microphone.some((device) => device.deviceId === selectedSource.audioDeviceId) ? [{ value: selectedSource.audioDeviceId, label: 'Saved audio input (Unavailable)' }] : []),
          { value: '', label: 'Select an audio input' },
          ...explicitAudioInputDevices(inputDeviceOptions.microphone).map((device) => ({ value: device.deviceId, label: device.label })),
        ]} />}
        <Select size="sm" label="Resolution" labelPlacement="inline" disabled={working} value={selectedSource.cameraResolution ?? 'device-default'} onValueChange={(cameraResolution) => onUpdateCameraCaptureSettings(selectedSource, { cameraResolution })} options={CAMERA_RESOLUTION_OPTIONS} />
        <Select size="sm" label="FPS" labelPlacement="inline" disabled={working} value={selectedSource.cameraFrameRate === undefined ? '' : String(selectedSource.cameraFrameRate)} onValueChange={(rate) => onUpdateCameraCaptureSettings(selectedSource, { cameraFrameRate: rate ? Number(rate) as CameraFrameRatePreset : undefined })} options={[
          { value: '', label: 'Device Default' },
          ...CAMERA_FRAME_RATE_OPTIONS.map((rate) => ({ value: String(rate), label: `${rate} FPS` })),
        ]} />
      </>}
      {selectedSource.kind === 'ndi' && <>
        <TextField label="NDI source" value={selectedSource.ndiSourceName ?? ''} readOnly onValueChange={() => undefined} />
        <Checkbox label="Capture audio" checked={selectedSource.captureAudioEnabled !== false} onCheckedChange={(enabled) => updateSource(selectedSource.id, (current) => ({ ...current, captureAudioEnabled: enabled }))} />
        <Button onClick={() => onReconnectNdi?.(selectedSource)}>Reconnect NDI source</Button>
      </>}
      {selectedSource.kind === 'desktop-audio' && !runtimesSnapshot.has(selectedSource.id) && desktopAudioMode !== 'unavailable' && <Button size="sm" disabled={working} onClick={() => desktopAudioMode === 'system-tap' ? onAddSystemAudioCapture(selectedSource.id) : onOpenCapturePicker('audio', selectedSource.id)}>Start Capture</Button>}
      {selectedSource.kind === 'application-audio' && <>
        <Button size="sm" disabled={working} onClick={() => onOpenApplicationAudioPicker(selectedSource.id)}>{runtimesSnapshot.has(selectedSource.id) ? 'Change Application' : 'Reconnect Application'}</Button>
        <TextField size="sm" label="Application path" labelPlacement="inline" readOnly value={selectedSource.applicationPath ?? ''} onValueChange={() => undefined} />
      </>}
      {(selectedSource.kind === 'display' || selectedSource.kind === 'window') && <>
        <Button size="sm" disabled={working} onClick={() => onOpenCapturePicker(selectedSource.kind === 'display' ? 'screen' : 'window', selectedSource.id)}>{runtimesSnapshot.has(selectedSource.id) ? 'Change Capture' : 'Reconnect Capture'}</Button>
        {selectedSource.kind === 'window' && <>
          <Checkbox label="Capture audio" checked={false} disabled onCheckedChange={() => undefined} />
          <div className="text-sm text-secondary">{WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE}</div>
        </>}
        {selectedSource.kind === 'display' && supportsApplicationAudioCapture(platform) && <>
          <Checkbox
            label="Capture audio"
            checked={captureAudioModeForSource(selectedSource, platform) !== 'off'}
            disabled={working}
            onCheckedChange={(enabled) => {
              if (enabled) onToggleDesktopCaptureAudio(selectedSource, true);
              else onToggleDesktopCaptureAudio(selectedSource, false);
            }}
          />
          {captureAudioModeForSource(selectedSource, platform) !== 'off' && <div className="flex items-center justify-between gap-2">
            <span className="text-secondary">{captureAudioModeForSource(selectedSource, platform) === 'system'
              ? 'System audio'
              : captureAudioApplicationName(selectedSource.captureAudioApplicationPath) ?? 'Application audio'}</span>
            <Button size="sm" disabled={working} onClick={() => onOpenCapturePicker(selectedSource.kind === 'display' ? 'screen' : 'window', selectedSource.id)}>Change audio</Button>
          </div>}
        </>}
        <Select size="sm" label="Capture Cursor" labelPlacement="inline" disabled={working} value={selectedSource.cursorMode ?? 'motion'} onValueChange={(cursorMode) => onUpdateCaptureCursorMode(selectedSource.id, cursorMode)} options={CURSOR_OPTIONS} />
      </>}
      {selectedSource.kind === 'browser' && <>
        <TextField size="sm" label="URL" labelPlacement="inline" readOnly value={selectedSource.url ?? ''} onValueChange={() => undefined} />
        <Checkbox label="Capture Audio" checked={selectedSource.browserAudioEnabled ?? false} onCheckedChange={(enabled) => updateBrowserAudio(selectedSource.id, enabled)} />
      </>}
        </Section.Body>
      </Section>}
      {supportsSourceTransform(selectedSource) && <SourceTransformSection
        source={selectedSource}
        canvasWidth={project.output.baseWidth}
        canvasHeight={project.output.baseHeight}
        platform={platform}
        onUpdateSourceTransform={onUpdateSourceTransform}
        onFitSource={fitSource}
        onCenterSource={centerSource}
        onResetTransform={onResetTransform}
      />}
      {supportsChromaKey(selectedSource) && <Section density="compact" className="source-property-section">
        <Section.Header><Section.Title>Crop</Section.Title></Section.Header>
        <Section.Body className="source-crop-grid">
          {cropField('top', 'Top')}
          {cropField('right', 'Right')}
          {cropField('bottom', 'Bottom')}
          {cropField('left', 'Left')}
        </Section.Body>
      </Section>}
      {selectedSource.kind === 'text' && textStyle && <Section density="compact" className="source-property-section">
        <Section.Header><Section.Title>Text</Section.Title></Section.Header>
        <Section.Body className="source-property-section-body">
        <Textarea label="Text" rows={3} commitOn="change" value={selectedSource.text ?? ''} onValueChange={(text) => patchSource({ text })} />
        <Select size="sm" label="Font" labelPlacement="inline" value={textStyle.fontFamily} onValueChange={(fontFamily) => patchTextStyle({ fontFamily })} options={[...new Set([textStyle.fontFamily, ...textFontFamiliesForPlatform(platform)])].map((font) => ({ value: font, label: font }))} />
        <NumberField size="sm" label="Size" labelPlacement="inline" min={1} max={512} value={textStyle.fontSize} onValueChange={(fontSize) => patchTextStyle({ fontSize })} />
        <div className="text-style-toggles">
          <Checkbox label="Bold" checked={textStyle.bold} onCheckedChange={(bold) => patchTextStyle({ bold })} />
          <Checkbox label="Italic" checked={textStyle.italic} onCheckedChange={(italic) => patchTextStyle({ italic })} />
        </div>
        <Select size="sm" label="Align" labelPlacement="inline" value={textStyle.horizontalAlignment} onValueChange={(horizontalAlignment) => patchTextStyle({ horizontalAlignment })} options={HORIZONTAL_ALIGN_OPTIONS} />
        <Select size="sm" label="Vertical" labelPlacement="inline" value={textStyle.verticalAlignment} onValueChange={(verticalAlignment) => patchTextStyle({ verticalAlignment })} options={VERTICAL_ALIGN_OPTIONS} />
        <ColorField {...COLOR_FIELD} label="Text color" value={selectedSource.color ?? '#ffffff'} onValueChange={(color) => patchSource({ color })} />
        <details className="filter-details text-style-details"><summary>Outline</summary>
          <Checkbox label="Enabled" checked={textStyle.outline.enabled} onCheckedChange={(enabled) => patchTextStyle({ outline: { ...textStyle.outline, enabled } })} />
          <ColorField {...COLOR_FIELD} label="Text outline color" disabled={!textStyle.outline.enabled} value={textStyle.outline.color} onValueChange={(color) => patchTextStyle({ outline: { ...textStyle.outline, color } })} />
          <Slider size="sm" label="Width" labelPlacement="inline" min={0} max={32} disabled={!textStyle.outline.enabled} value={textStyle.outline.width} onValueChange={(width) => patchTextStyle({ outline: { ...textStyle.outline, width } })} showValue formatValue={formatPx} />
        </details>
        <details className="filter-details text-style-details"><summary>Drop Shadow</summary>
          <Checkbox label="Enabled" checked={textStyle.shadow.enabled} onCheckedChange={(enabled) => patchTextStyle({ shadow: { ...textStyle.shadow, enabled } })} />
          <ColorField {...COLOR_FIELD} label="Text shadow color" disabled={!textStyle.shadow.enabled} value={textStyle.shadow.color} onValueChange={(color) => patchTextStyle({ shadow: { ...textStyle.shadow, color } })} />
          <Slider size="sm" label="Blur" labelPlacement="inline" min={0} max={100} disabled={!textStyle.shadow.enabled} value={textStyle.shadow.blur} onValueChange={(blur) => patchTextStyle({ shadow: { ...textStyle.shadow, blur } })} showValue formatValue={formatPx} />
          <NumberField size="sm" label="Offset X" labelPlacement="inline" min={-128} max={128} disabled={!textStyle.shadow.enabled} value={textStyle.shadow.offsetX} onValueChange={(offsetX) => patchTextStyle({ shadow: { ...textStyle.shadow, offsetX } })} />
          <NumberField size="sm" label="Offset Y" labelPlacement="inline" min={-128} max={128} disabled={!textStyle.shadow.enabled} value={textStyle.shadow.offsetY} onValueChange={(offsetY) => patchTextStyle({ shadow: { ...textStyle.shadow, offsetY } })} />
        </details>
        <details className="filter-details text-style-details"><summary>Background</summary>
          <ColorField {...COLOR_FIELD} label="Text background color" value={textStyle.background.color} onValueChange={(color) => patchTextStyle({ background: { ...textStyle.background, color } })} />
          <Slider size="sm" label="Opacity" labelPlacement="inline" min={0} max={100} value={Math.round(textStyle.background.opacity * 100)} onValueChange={(value) => patchTextStyle({ background: { ...textStyle.background, opacity: value / 100 } })} showValue formatValue={formatPercent} />
        </details>
        </Section.Body>
      </Section>}
      {supportsPlaybackRestart(selectedSource) && <Section density="compact" className="source-property-section playback-property-section">
        <Section.Header><Section.Title>Playback</Section.Title></Section.Header>
        <Section.Body className="source-property-section-body">
      {selectedSource.kind === 'media' && <>
        <div className="media-playback-scope" role="status" aria-live="polite">
          {playbackInProgram ? 'Program playback' : 'Starts in Program'}
        </div>
        <div className="media-playback-controls">
          <Button size="sm" disabled={!playbackInProgram || !mediaElements.has(selectedSource.id)} onClick={() => onTogglePlayback(selectedSource.id)}>{programPlaybackPaused ? <Play size={12} /> : <Pause size={12} />}{programPlaybackToggleLabel}</Button>
          <Button size="sm" disabled={!playbackInProgram || !mediaElements.has(selectedSource.id)} onClick={() => onRestartPlayback(selectedSource.id)}><Play size={12} />Restart</Button>
          <Button size="sm" disabled={!playbackInProgram || !mediaElements.has(selectedSource.id)} onClick={() => onStopPlayback(selectedSource.id)}><Square size={11} />Stop</Button>
        </div>
        <Checkbox label="Loop" checked={selectedSource.loop ?? false} onCheckedChange={(loop) => patchSource({ loop })} />
        <Checkbox label="Show nothing when playback ends" checked={selectedSource.showNothingWhenPlaybackEnds ?? true} onCheckedChange={(showNothingWhenPlaybackEnds) => patchSource({ showNothingWhenPlaybackEnds })} />
      </>}
      {selectedSource.kind === 'slideshow' && <div className="slideshow-properties">
        <SlideshowAutoAdvance source={selectedSource} onUpdate={updateSource} />
        <NumberField size="sm" label="Slide duration" labelPlacement="inline" suffix="s" min={1} max={600} value={selectedSource.slideshowIntervalSeconds ?? 5} onValueChange={(seconds) => patchSource({ slideshowIntervalSeconds: clampInt(seconds, 1, 600) })} />
        <Checkbox label="Loop" checked={selectedSource.slideshowLoop ?? true} onCheckedChange={(slideshowLoop) => patchSource({ slideshowLoop })} />
        <div className="slideshow-list" aria-label="Slideshow images">{(selectedSource.slideshowImages ?? []).map((image, index) => <div className="slideshow-image-row" key={image.assetId}>
          <span title={image.name}>{index + 1}. {image.name}</span>
          <div><Button.Icon variant="ghost" size="xs" label={`Move ${image.name} up`} disabled={index === 0} onClick={() => moveSlideshowImage(selectedSource.id, index, -1)}><ChevronUp /></Button.Icon><Button.Icon variant="ghost" size="xs" label={`Move ${image.name} down`} disabled={index === (selectedSource.slideshowImages?.length ?? 0) - 1} onClick={() => moveSlideshowImage(selectedSource.id, index, 1)}><ChevronDown /></Button.Icon><Button.Icon variant="ghost" size="xs" label={`Remove ${image.name}`} disabled={(selectedSource.slideshowImages?.length ?? 0) <= 1} onClick={() => removeSlideshowImage(selectedSource.id, index)}><X /></Button.Icon></div>
        </div>)}</div>
        <Button size="sm" fullWidth disabled={working || (selectedSource.slideshowImages?.length ?? 0) >= 100} onClick={() => addSlideshowImage(selectedSource.id)}><Plus size={12} />Add Images</Button>
      </div>}
      {supportsPlaybackRestart(selectedSource) && <Checkbox label="Reset when entering Program" checked={selectedSource.restartPlaybackWhenActive === true} onCheckedChange={(restartPlaybackWhenActive) => patchSource({ restartPlaybackWhenActive })} />}
        </Section.Body>
      </Section>}
      {audioSettingsVisible && <Section density="compact" className="source-property-section">
        <Section.Header><Section.Title>Audio</Section.Title></Section.Header>
        <Section.Body className="source-property-section-body">
      <div className="volume-property">
        <Slider size="sm" label="Volume" labelPlacement="inline" min={0} max={200} value={Math.round(selectedSource.muted ? 0 : selectedSource.volume * 100)} onValueChange={(value) => updateSourceSettings(selectedSource.id, { volume: value / 100, muted: false })} />
        <Button.Icon variant="ghost" size="sm" label="Mute source" pressed={selectedSource.muted} tooltip={selectedSource.muted ? 'Unmute source' : 'Mute source'} onClick={() => updateSourceSettings(selectedSource.id, { volume: selectedSource.volume, muted: !selectedSource.muted })}>{selectedSource.muted ? <VolumeX /> : <Volume2 />}</Button.Icon>
      </div>
      <Slider size="sm" label="Balance" labelPlacement="inline" min={-100} max={100} fillFrom={0} value={Math.round((selectedSource.balance ?? 0) * 100)} onValueChange={(value) => patchSource({ balance: value / 100 })} showValue formatValue={formatBalance} />
      <Select size="sm" label="Audio Monitoring" labelPlacement="inline" value={audioMonitoring} onValueChange={(monitoring) => updateSourceMonitoring(selectedSource.id, monitoring)} options={MONITORING_OPTIONS} />
      <details className="filter-details"><summary>Audio Tracks</summary>
        <div className="audio-track-grid">{AUDIO_TRACKS.map((track) => <Checkbox key={track} label={`Track ${track}`} checked={(selectedSource.audioTracks ?? [1]).includes(track)} onCheckedChange={(enabled) => updateSourceAudioTrack(selectedSource.id, track, enabled)} />)}</div>
      </details>
      <details className="filter-details"><summary>Audio Filters</summary>
        <Slider size="sm" label="Gain" labelPlacement="inline" min={-30} max={30} step={0.5} fillFrom={0} value={af?.gainDb ?? 0} onValueChange={(gainDb) => patchAudioFilters({ gainDb })} showValue formatValue={formatDb} />
        {selectedSource.kind === 'microphone' && <Checkbox label="Neural Noise Suppression" checked={af?.noiseSuppression ?? false} onCheckedChange={(noiseSuppression) => patchAudioFilters({ noiseSuppression })} />}
        <Checkbox label="Noise Gate" checked={af?.noiseGate ?? false} onCheckedChange={(noiseGate) => patchAudioFilters({ noiseGate })} />
        <Slider size="sm" label="Gate opens" labelPlacement="inline" min={-80} max={0} disabled={gateOff} value={gateOpen} onValueChange={(noiseGateOpenThresholdDb) => patchAudioFilters({ noiseGateOpenThresholdDb })} showValue formatValue={formatDb} />
        <Slider size="sm" label="Gate closes" labelPlacement="inline" min={-80} max={gateOpen} disabled={gateOff} value={af?.noiseGateCloseThresholdDb ?? -32} onValueChange={(noiseGateCloseThresholdDb) => patchAudioFilters({ noiseGateCloseThresholdDb })} showValue formatValue={formatDb} />
        <Slider size="sm" label="Attack" labelPlacement="inline" min={1} max={100} disabled={gateOff} value={af?.noiseGateAttackMs ?? 10} onValueChange={(noiseGateAttackMs) => patchAudioFilters({ noiseGateAttackMs })} showValue formatValue={formatMs} />
        <Slider size="sm" label="Hold" labelPlacement="inline" min={0} max={1000} step={10} disabled={gateOff} value={af?.noiseGateHoldMs ?? 150} onValueChange={(noiseGateHoldMs) => patchAudioFilters({ noiseGateHoldMs })} showValue formatValue={formatMs} />
        <Slider size="sm" label="Release" labelPlacement="inline" min={10} max={1000} step={10} disabled={gateOff} value={af?.noiseGateReleaseMs ?? 250} onValueChange={(noiseGateReleaseMs) => patchAudioFilters({ noiseGateReleaseMs })} showValue formatValue={formatMs} />
        <Checkbox label="Expander" checked={af?.expander ?? false} onCheckedChange={(expander) => patchAudioFilters({ expander })} />
        <Slider size="sm" label="Threshold" labelPlacement="inline" min={-80} max={0} disabled={expanderOff} value={af?.expanderThresholdDb ?? -40} onValueChange={(expanderThresholdDb) => patchAudioFilters({ expanderThresholdDb })} showValue formatValue={formatDb} />
        <Slider size="sm" label="Ratio" labelPlacement="inline" min={1} max={10} step={0.5} disabled={expanderOff} value={af?.expanderRatio ?? 2} onValueChange={(expanderRatio) => patchAudioFilters({ expanderRatio })} showValue formatValue={formatRatio} />
        <Slider size="sm" label="Attack" labelPlacement="inline" min={1} max={100} disabled={expanderOff} value={af?.expanderAttackMs ?? 10} onValueChange={(expanderAttackMs) => patchAudioFilters({ expanderAttackMs })} showValue formatValue={formatMs} />
        <Slider size="sm" label="Release" labelPlacement="inline" min={10} max={1000} step={10} disabled={expanderOff} value={af?.expanderReleaseMs ?? 150} onValueChange={(expanderReleaseMs) => patchAudioFilters({ expanderReleaseMs })} showValue formatValue={formatMs} />
        <Checkbox label="Compressor" checked={af?.compressor ?? false} onCheckedChange={(compressor) => patchAudioFilters({ compressor })} />
        <Slider size="sm" label="Threshold" labelPlacement="inline" min={-60} max={0} disabled={compressorOff} value={af?.compressorThresholdDb ?? -18} onValueChange={(compressorThresholdDb) => patchAudioFilters({ compressorThresholdDb })} showValue formatValue={formatDb} />
        <Slider size="sm" label="Ratio" labelPlacement="inline" min={1} max={20} step={1} disabled={compressorOff} value={af?.compressorRatio ?? 4} onValueChange={(compressorRatio) => patchAudioFilters({ compressorRatio })} showValue formatValue={formatRatio} />
        <Checkbox label="Limiter" checked={af?.limiter ?? false} onCheckedChange={(limiter) => patchAudioFilters({ limiter })} />
      </details>
        </Section.Body>
      </Section>}
      {selectedSource.kind !== 'group' && selectedSource.kind !== 'scene' && <Section density="compact" className="source-property-section">
        <Section.Header><Section.Title>Appearance</Section.Title></Section.Header>
        <Section.Body className="source-property-section-body">
      {selectedSource.kind === 'color' && <ColorField {...COLOR_FIELD} label="Color" value={selectedSource.color ?? '#ffffff'} onValueChange={(color) => patchSource({ color })} />}
      <details className="filter-details"><summary>Color Correction</summary>
        <Slider size="sm" label="Brightness" labelPlacement="inline" min={0} max={200} value={selectedFilters.brightness} onValueChange={(brightness) => patchFilters({ brightness })} showValue formatValue={formatPercent} />
        <Slider size="sm" label="Contrast" labelPlacement="inline" min={0} max={200} value={selectedFilters.contrast} onValueChange={(contrast) => patchFilters({ contrast })} showValue formatValue={formatPercent} />
        <Slider size="sm" label="Saturation" labelPlacement="inline" min={0} max={200} value={selectedFilters.saturation} onValueChange={(saturation) => patchFilters({ saturation })} showValue formatValue={formatPercent} />
        <Slider size="sm" label="Opacity" labelPlacement="inline" min={0} max={100} value={selectedFilters.opacity} onValueChange={(opacity) => patchFilters({ opacity })} showValue formatValue={formatPercent} />
        <Slider size="sm" label="Blur" labelPlacement="inline" min={0} max={20} value={selectedFilters.blur} onValueChange={(blur) => patchFilters({ blur })} showValue formatValue={formatPx} />
      </details>
      {supportsChromaKey(selectedSource) && <details className="filter-details"><summary>Chroma Key</summary>
        <Checkbox label="Enable" checked={selectedChromaKey.enabled} onCheckedChange={(enabled) => patchChromaKey({ enabled })} />
        <ColorField {...COLOR_FIELD} label="Key Color" value={selectedChromaKey.keyColor} onValueChange={(keyColor) => patchChromaKey({ keyColor })} />
        <Slider size="sm" label="Similarity" labelPlacement="inline" min={0} max={100} disabled={!selectedChromaKey.enabled} value={selectedChromaKey.similarity} onValueChange={(similarity) => patchChromaKey({ similarity })} showValue />
        <Slider size="sm" label="Smoothness" labelPlacement="inline" min={0} max={100} disabled={!selectedChromaKey.enabled} value={selectedChromaKey.smoothness} onValueChange={(smoothness) => patchChromaKey({ smoothness })} showValue />
      </details>}
        </Section.Body>
      </Section>}
    </div>
  );
}
