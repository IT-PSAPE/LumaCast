import { useCallback, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { AlignBottomSimple, AlignCenterVerticalSimple, AlignTopSimple, Pause, Play, SpeakerHigh, SpeakerSlash, Square, Trash } from '@phosphor-icons/react';
import { Button, Checkbox, ColorField, FieldPrefix, FieldSuffix, InspectorField, InspectorHeading, InspectorSection, InspectorSections, Label, NumberField, Body, SegmentedControl, Select, Slider, Textarea, TextField, ToggleGroup, Tooltip, ArrowCounterClockwise, Plus, TextAlignCenter, TextAlignLeft, TextAlignRight, TextB, TextItalic } from '@lumacast/ui';
import { canReferenceScene, MAX_SOURCE_TEXT_LENGTH, WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE, captureAudioApplicationName, captureAudioModeForSource, isPageSource, supportsApplicationAudioCapture, textFontFamiliesForPlatform, type DesktopAudioCaptureMode, type StreamPlatform, AUDIO_TRACKS, CAMERA_FRAME_RATE_OPTIONS, CAMERA_RESOLUTION_OPTIONS, type AudioFilters, type AudioMonitoring, type AudioTrack, type CameraFrameRatePreset, type CaptureCursorMode, type ChromaKeyFilter, type SourceCrop, type SourceFilters, type StreamProject, type StreamScene, type StreamSource, type StreamTextStyle, defaultAudioMonitoring } from '@lumacast/stream-model';
import { useOnlineVideoState } from '../source/online-video-playback';
import { getSourceRuntimeId } from '../source/source-runtime';
import { sourceIcon, supportsSourceTransform } from '../source/source-ui';
import { getSlidePlaybackRevision, isSlidePlaybackManuallyPaused, setSourceSlideshowAutoAdvance, subscribeSlidePlayback } from '../source/slideshow';
import { explicitAudioInputDevices, type InputCaptureKind, type InputDeviceOption } from '../features/capture';
import { SlideshowImageList } from './slideshow-image-list';
import { SourceTransformSection } from './source-transform-section';
import type { SourceStatus } from '../source/source-availability';

/** Shared props of every colour row: inline label, opaque hex. */
const COLOR_FIELD = { allowAlpha: false } as const;

const STORAGE_KEY = 'lumacast.stream.source-property-sections';
const CLOSED_AT_FIRST = ['audio-tracks', 'audio-filters', 'color-correction'] as const;

const CURSOR_OPTIONS: ReadonlyArray<{ value: CaptureCursorMode; label: string }> = [
  { value: 'always', label: 'Always' },
  { value: 'motion', label: 'Only when moving' },
  { value: 'never', label: 'Never' },
];
const MONITORING_OPTIONS: ReadonlyArray<{ value: AudioMonitoring; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'monitor-only', label: 'Monitor only' },
  { value: 'monitor-and-output', label: 'Monitor and output' },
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
  if (source.kind === 'host-feed') return 'App output';
  if (source.kind === 'ndi') return 'NDI';
  if (source.kind === 'online-video') return 'Online video';
  const label = source.kind.replace('-', ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function supportsChromaKey(source: StreamSource): boolean {
  return ['display', 'window', 'camera', 'image', 'slideshow', 'presentation', 'browser', 'online-video'].includes(source.kind)
    || (source.kind === 'media' && source.mediaKind === 'video');
}

function supportsPlaybackRestart(source: StreamSource): boolean {
  return source.kind === 'media' || isPageSource(source) || source.kind === 'slideshow' || source.kind === 'presentation';
}

function supportsColorCorrection(source: StreamSource): boolean {
  if (source.kind === 'media') return source.mediaKind !== 'audio';
  return !['group', 'scene', 'microphone', 'desktop-audio', 'application-audio'].includes(source.kind);
}

function hasSourceConfiguration(source: StreamSource): boolean {
  return ['group', 'scene', 'camera', 'microphone', 'ndi', 'desktop-audio', 'application-audio', 'display', 'window', 'browser', 'online-video'].includes(source.kind);
}

export interface SourcePropertiesProps {
  onReconnectNdi?: (source: StreamSource) => void;
  sourceStatus?: SourceStatus;
  onReconnectInput?: (source: StreamSource) => void;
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
  /** Omitted when the selected source cannot be removed from the active scene. */
  onRemove?: () => void;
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
  onMoveSlideshowImage: (sourceId: string, index: number, target: number) => void;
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

/** A labelled slider with its current value written beside it. */
function ValueSlider({ display, onChange, ...slider }: {
  label: string; min: number; max: number; step?: number; fillFrom?: number; value: number;
  onChange: (value: number) => void; display: ReactNode;
}) {
  return <Slider {...slider} onValueChange={onChange}><Slider.Value>{display}</Slider.Value></Slider>;
}

interface PlaybackActions {
  onToggle: () => void;
  onRestart: () => void;
  onStop: () => void;
}

/** Null while there is nothing to play. */
function PlaybackButtons({ playback, onToggle, onRestart, onStop }: PlaybackActions & { playback: { paused: boolean; ended: boolean } | null }) {
  const disabled = playback === null;
  const paused = playback === null || playback.paused || playback.ended;
  return <InspectorSection.Row>
    <Button className="flex-1" disabled={disabled} onClick={onToggle}>
      {paused ? <Play className="size-icon-sm" /> : <Pause className="size-icon-sm" />}{playback?.ended ? 'Replay' : paused ? 'Play' : 'Pause'}
    </Button>
    <Button className="flex-1" disabled={disabled} onClick={onRestart}><ArrowCounterClockwise className="size-icon-sm" />Restart</Button>
    <Button className="flex-1" disabled={disabled} onClick={onStop}><Square className="size-icon-sm" />Stop</Button>
  </InspectorSection.Row>;
}

/** Its own component, because the position changes several times a second. */
function OnlineVideoButtons({ source, ...actions }: PlaybackActions & { source: StreamSource }) {
  return <PlaybackButtons playback={useOnlineVideoState(getSourceRuntimeId(source))} {...actions} />;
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
  sourceStatus,
  onReconnectInput,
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
  const audioSettingsVisible = hasAudioMeter || selectedSource.kind === 'online-video' || (selectedSource.kind === 'media'
    && (selectedSource.mediaKind === 'video' || selectedSource.mediaKind === 'audio'));
  const audioMonitoring = selectedSource.audioMonitoring ?? defaultAudioMonitoring(selectedSource.kind,
    selectedSource.kind === 'media' ? selectedSource.mediaKind : undefined);
  const patchTextStyle = (patch: Partial<StreamTextStyle>) => updateTextStyle(selectedSource.id, (style) => ({ ...style, ...patch }));
  const patchAudioFilters = (patch: Partial<AudioFilters>) => updateSourceAudioFilters(selectedSource.id, patch);
  const patchFilters = (patch: Partial<SourceFilters>) => updateSourceFilters(selectedSource.id, patch);
  const patchChromaKey = (patch: Partial<ChromaKeyFilter>) => updateSourceChromaKey(selectedSource.id, patch);
  const patchSource = (patch: Partial<StreamSource>) => updateSource(selectedSource.id, (source) => ({ ...source, ...patch }));
  const cropField = (side: keyof SourceCrop, label: string) => (
    <NumberField
      min={0}
      max={16384}
      step={1}
      precision={0}
      aria-label={label}
      value={selectedCrop[side]}
      onValueChange={(value) => updateSourceCrop(selectedSource.id, { [side]: clampInt(value, 0, 16384) })}
    >
      <FieldPrefix>{label}</FieldPrefix>
      <FieldSuffix>px</FieldSuffix>
    </NumberField>
  );
  const lastBackgroundOpacity = useRef(new Map<string, number>());
  const gateOpen = af?.noiseGateOpenThresholdDb ?? -26;
  const mediaPlayback = selectedSource.kind === 'media' ? mediaPlaybackStates[selectedSource.id] : undefined;
  const playbackActions: PlaybackActions = {
    onToggle: () => onTogglePlayback(selectedSource.id), onRestart: () => onRestartPlayback(selectedSource.id), onStop: () => onStopPlayback(selectedSource.id),
  };

  const slideshowImages = selectedSource.slideshowImages ?? [];
  const setBackgroundVisible = (visible: boolean) => {
    if (!textStyle) return;
    if (!visible) lastBackgroundOpacity.current.set(selectedSource.id, textStyle.background.opacity);
    patchTextStyle({ background: { ...textStyle.background, opacity: visible ? lastBackgroundOpacity.current.get(selectedSource.id) ?? 1 : 0 } });
  };

  return (
    <InspectorSections storageKey={STORAGE_KEY} closedAtFirst={CLOSED_AT_FIRST}>
      <InspectorHeading icon={sourceIcon(selectedSource.kind, selectedSource.mediaKind)} name={selectedSource.name} type={sourceTypeLabel(selectedSource)}>
        {onRemove && <Button.Icon variant="ghost" size="md" label="Remove source" onClick={onRemove}><Trash /></Button.Icon>}
      </InspectorHeading>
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
      {supportsChromaKey(selectedSource) && <InspectorSection id="crop">
        <InspectorSection.Header>Crop</InspectorSection.Header>
        <InspectorSection.Body>
          <InspectorSection.Row columns={2}>{cropField('top', 'Top')}{cropField('bottom', 'Bottom')}</InspectorSection.Row>
          <InspectorSection.Row columns={2}>{cropField('left', 'Left')}{cropField('right', 'Right')}</InspectorSection.Row>
        </InspectorSection.Body>
      </InspectorSection>}
      {hasSourceConfiguration(selectedSource) && <InspectorSection id="source">
        <InspectorSection.Header>Source</InspectorSection.Header>
        <InspectorSection.Body>
          {selectedSource.kind === 'group' && <InspectorField label="Name">
            <TextField
              maxLength={120}
              commitOn="change"
              value={selectedSource.name}
              onValueChange={(name) => patchSource({ name })}
            />
          </InspectorField>}
          {selectedSource.kind === 'scene' && <InspectorField label="Scene">
            <Select
              value={selectedSource.referencedSceneId ?? ''}
              onValueChange={(sceneId) => {
                const target = project.scenes.find((scene) => scene.id === sceneId);
                if (!target || !canReferenceScene(project.scenes, activeSceneId, target.id)) return;
                patchSource({ name: target.name, referencedSceneId: target.id });
              }}
            >
              {referenceableScenes.map((scene) => <Select.Option key={scene.id} value={scene.id}>{scene.name}</Select.Option>)}
            </Select>
          </InspectorField>}
          {(selectedSource.kind === 'camera' || selectedSource.kind === 'microphone') && <InspectorField label="Device" disabled={working}>
            <Select
              disabled={working}
              value={selectedSource.deviceId ?? ''}
              onValueChange={(deviceId) => onSwitchInputDevice(selectedSource, deviceId || undefined)}
            >
              {[
                ...(selectedSource.deviceId && !inputDeviceOptions[selectedSource.kind].some((device) => device.deviceId === selectedSource.deviceId) ? [{ value: selectedSource.deviceId, label: `${selectedSource.name} (unavailable)` }] : []),
                { value: '', label: 'Default device' },
                ...inputDeviceOptions[selectedSource.kind].map((device) => ({ value: device.deviceId, label: device.label })),
              ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </InspectorField>}
          {(selectedSource.kind === 'camera' || selectedSource.kind === 'microphone') && sourceStatus?.state === 'unavailable'
            && !runtimesSnapshot.has(selectedSource.id) && <Button fullWidth disabled={working} onClick={() => onReconnectInput?.(selectedSource)}>Reconnect</Button>}
          {selectedSource.kind === 'camera' && <>
            <Checkbox label="Capture audio" checked={selectedSource.captureAudioEnabled === true} disabled={working} onCheckedChange={(captureAudioEnabled) => onUpdateCameraAudioSettings(selectedSource, { captureAudioEnabled, audioDeviceId: selectedSource.audioDeviceId })} />
            {selectedSource.captureAudioEnabled === true && <InspectorField label="Audio input" disabled={working}>
              <Select
                disabled={working}
                value={selectedSource.audioDeviceId ?? ''}
                onValueChange={(audioDeviceId) => onUpdateCameraAudioSettings(selectedSource, { captureAudioEnabled: true, audioDeviceId: audioDeviceId || undefined })}
              >
                {[
                  ...(selectedSource.audioDeviceId && !inputDeviceOptions.microphone.some((device) => device.deviceId === selectedSource.audioDeviceId) ? [{ value: selectedSource.audioDeviceId, label: 'Saved audio input (unavailable)' }] : []),
                  { value: '', label: 'Select an audio input' },
                  ...explicitAudioInputDevices(inputDeviceOptions.microphone).map((device) => ({ value: device.deviceId, label: device.label })),
                ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </InspectorField>}
            <InspectorField label="Resolution" disabled={working}>
              <Select
                disabled={working}
                value={selectedSource.cameraResolution ?? 'device-default'}
                onValueChange={(cameraResolution) => onUpdateCameraCaptureSettings(selectedSource, { cameraResolution })}
              >
                {CAMERA_RESOLUTION_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </InspectorField>
            <InspectorField label="FPS" disabled={working}>
              <Select
                disabled={working}
                value={selectedSource.cameraFrameRate === undefined ? '' : String(selectedSource.cameraFrameRate)}
                onValueChange={(rate) => onUpdateCameraCaptureSettings(selectedSource, { cameraFrameRate: rate ? Number(rate) as CameraFrameRatePreset : undefined })}
              >
                {[
                  { value: '', label: 'Device default' },
                  ...CAMERA_FRAME_RATE_OPTIONS.map((rate) => ({ value: String(rate), label: `${rate} FPS` })),
                ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </InspectorField>
          </>}
          {selectedSource.kind === 'ndi' && <>
            <InspectorField label="NDI source">
              <TextField value={selectedSource.ndiSourceName ?? ''} readOnly onValueChange={() => undefined} />
            </InspectorField>
            <Checkbox label="Capture audio" checked={selectedSource.captureAudioEnabled !== false} onCheckedChange={(enabled) => updateSource(selectedSource.id, (current) => ({ ...current, captureAudioEnabled: enabled }))} />
            <Button fullWidth onClick={() => onReconnectNdi?.(selectedSource)}>Reconnect</Button>
          </>}
          {selectedSource.kind === 'desktop-audio' && !runtimesSnapshot.has(selectedSource.id) && desktopAudioMode !== 'unavailable' && <Button fullWidth disabled={working} onClick={() => desktopAudioMode === 'system-tap' ? onAddSystemAudioCapture(selectedSource.id) : onOpenCapturePicker('audio', selectedSource.id)}>Start capture</Button>}
          {selectedSource.kind === 'application-audio' && <>
            <Button fullWidth disabled={working} onClick={() => onOpenApplicationAudioPicker(selectedSource.id)}>{runtimesSnapshot.has(selectedSource.id) ? 'Change application' : 'Reconnect application'}</Button>
            <InspectorField label="Path">
              <TextField
                readOnly
                value={selectedSource.applicationPath ?? ''}
                onValueChange={() => undefined}
              />
            </InspectorField>
          </>}
          {(selectedSource.kind === 'display' || selectedSource.kind === 'window') && <>
            <Button fullWidth disabled={working} onClick={() => onOpenCapturePicker(selectedSource.kind === 'display' ? 'screen' : 'window', selectedSource.id)}>{runtimesSnapshot.has(selectedSource.id) ? 'Change capture' : 'Reconnect capture'}</Button>
            {selectedSource.kind === 'window' && <>
              <Checkbox label="Capture audio" checked={false} disabled onCheckedChange={() => undefined} />
              <Body.sm tone="muted">{WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE}</Body.sm>
            </>}
            {selectedSource.kind === 'display' && supportsApplicationAudioCapture(platform) && <>
              <Checkbox
                label="Capture audio"
                checked={captureAudioModeForSource(selectedSource, platform) !== 'off'}
                disabled={working}
                onCheckedChange={(enabled) => onToggleDesktopCaptureAudio(selectedSource, enabled)}
              />
              {captureAudioModeForSource(selectedSource, platform) !== 'off' && <InspectorField label="Audio" disabled={working}>
                <div className="flex items-center justify-between gap-2">
                  <Label.sm tone="primary" className="min-w-0 truncate">{captureAudioModeForSource(selectedSource, platform) === 'system'
                    ? 'System audio'
                    : captureAudioApplicationName(selectedSource.captureAudioApplicationPath) ?? 'Application audio'}</Label.sm>
                  <Button disabled={working} aria-label="Change audio" onClick={() => onOpenCapturePicker(selectedSource.kind === 'display' ? 'screen' : 'window', selectedSource.id)}>Change</Button>
                </div>
              </InspectorField>}
            </>}
            <InspectorField label="Cursor" disabled={working}>
              <Select
                disabled={working}
                value={selectedSource.cursorMode ?? 'motion'}
                onValueChange={(cursorMode) => onUpdateCaptureCursorMode(selectedSource.id, cursorMode)}
              >
                {CURSOR_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </InspectorField>
          </>}
          {isPageSource(selectedSource) && <InspectorField label={selectedSource.kind === 'browser' ? 'URL' : 'Video link'}>
            <TextField readOnly value={selectedSource.url ?? ''} onValueChange={() => undefined} />
          </InspectorField>}
          {selectedSource.kind === 'browser'
            && <Checkbox label="Capture audio" checked={selectedSource.browserAudioEnabled ?? false} onCheckedChange={(enabled) => updateBrowserAudio(selectedSource.id, enabled)} />}
        </InspectorSection.Body>
      </InspectorSection>}
      {selectedSource.kind === 'text' && textStyle && <InspectorSection id="text">
        <InspectorSection.Header>Text</InspectorSection.Header>
        <InspectorSection.Body>
          <Textarea
            rows={3}
            commitOn="change"
            aria-label="Text"
            maxLength={MAX_SOURCE_TEXT_LENGTH}
            value={selectedSource.text ?? ''}
            onValueChange={(text) => patchSource({ text: text.slice(0, MAX_SOURCE_TEXT_LENGTH) })}
          />
          <Select aria-label="Font" value={textStyle.fontFamily} onValueChange={(fontFamily) => patchTextStyle({ fontFamily })}>
            {[...new Set([textStyle.fontFamily, ...textFontFamiliesForPlatform(platform)])].map((font) => <Select.Option key={font} value={font}>{font}</Select.Option>)}
          </Select>
          <InspectorSection.Row columns={2}>
            <NumberField aria-label="Size" min={1} max={512} value={textStyle.fontSize} onValueChange={(fontSize) => patchTextStyle({ fontSize })}>
              <FieldPrefix>Size</FieldPrefix>
              <FieldSuffix>px</FieldSuffix>
            </NumberField>
            <ToggleGroup
              aria-label="Text formatting"
              fill
              value={[...(textStyle.bold ? ['bold'] : []), ...(textStyle.italic ? ['italic'] : [])]}
              onValueChange={(styles) => patchTextStyle({ bold: styles.includes('bold'), italic: styles.includes('italic') })}
            >
              <ToggleGroup.Icon value="bold" label="Bold"><TextB className="size-icon-md" /></ToggleGroup.Icon>
              <ToggleGroup.Icon value="italic" label="Italic"><TextItalic className="size-icon-md" /></ToggleGroup.Icon>
            </ToggleGroup>
          </InspectorSection.Row>
          <InspectorSection.Row columns={2}>
            <SegmentedControl fill aria-label="Horizontal text alignment" value={textStyle.horizontalAlignment} onValueChange={(value) => patchTextStyle({ horizontalAlignment: value as StreamTextStyle['horizontalAlignment'] })}>
              <SegmentedControl.Icon value="left" title="Align left" aria-label="Align left"><TextAlignLeft /></SegmentedControl.Icon>
              <SegmentedControl.Icon value="center" title="Align center" aria-label="Align center"><TextAlignCenter /></SegmentedControl.Icon>
              <SegmentedControl.Icon value="right" title="Align right" aria-label="Align right"><TextAlignRight /></SegmentedControl.Icon>
            </SegmentedControl>
            <SegmentedControl fill aria-label="Vertical text alignment" value={textStyle.verticalAlignment} onValueChange={(value) => patchTextStyle({ verticalAlignment: value as StreamTextStyle['verticalAlignment'] })}>
              <SegmentedControl.Icon value="top" title="Align top" aria-label="Align top"><AlignTopSimple /></SegmentedControl.Icon>
              <SegmentedControl.Icon value="center" title="Align middle" aria-label="Align middle"><AlignCenterVerticalSimple /></SegmentedControl.Icon>
              <SegmentedControl.Icon value="bottom" title="Align bottom" aria-label="Align bottom"><AlignBottomSimple /></SegmentedControl.Icon>
            </SegmentedControl>
          </InspectorSection.Row>
          <InspectorField label="Color">
            <ColorField {...COLOR_FIELD} value={selectedSource.color ?? '#ffffff'} onValueChange={(color) => patchSource({ color })} />
          </InspectorField>
        </InspectorSection.Body>
      </InspectorSection>}
      {selectedSource.kind === 'slideshow' && <InspectorSection id="images">
        <InspectorSection.Header>Images</InspectorSection.Header>
        <InspectorSection.Body>
          <SlideshowImageList
            images={slideshowImages}
            onMove={(index, target) => moveSlideshowImage(selectedSource.id, index, target)}
            onRemove={(index) => removeSlideshowImage(selectedSource.id, index)}
          />
          <Button fullWidth disabled={working || slideshowImages.length >= 100} onClick={() => addSlideshowImage(selectedSource.id)}><Plus className="size-icon-sm" />Add images</Button>
        </InspectorSection.Body>
      </InspectorSection>}
      {selectedSource.kind === 'color' && <InspectorSection id="color">
        <InspectorSection.Header>Color</InspectorSection.Header>
        <InspectorSection.Body>
          <InspectorField label="Color">
            <ColorField
              {...COLOR_FIELD}
              value={selectedSource.color ?? '#ffffff'}
              onValueChange={(color) => patchSource({ color })}
            />
          </InspectorField>
        </InspectorSection.Body>
      </InspectorSection>}
      {selectedSource.kind === 'text' && textStyle && <>
        <InspectorSection enabled={textStyle.outline.enabled} onEnabledChange={(enabled) => patchTextStyle({ outline: { ...textStyle.outline, enabled } })}>
          <InspectorSection.Header>Outline</InspectorSection.Header>
          <InspectorSection.Body>
            <InspectorField label="Color">
              <ColorField
                {...COLOR_FIELD}
                value={textStyle.outline.color}
                onValueChange={(color) => patchTextStyle({ outline: { ...textStyle.outline, color } })}
              />
            </InspectorField>
            <ValueSlider
              label="Width"
              min={0}
              max={32}
              value={textStyle.outline.width}
              onChange={(width) => patchTextStyle({ outline: { ...textStyle.outline, width } })}
              display={formatPx(textStyle.outline.width)}
            />
          </InspectorSection.Body>
        </InspectorSection>
        <InspectorSection enabled={textStyle.shadow.enabled} onEnabledChange={(enabled) => patchTextStyle({ shadow: { ...textStyle.shadow, enabled } })}>
          <InspectorSection.Header>Drop shadow</InspectorSection.Header>
          <InspectorSection.Body>
            <InspectorField label="Color">
              <ColorField
                {...COLOR_FIELD}
                value={textStyle.shadow.color}
                onValueChange={(color) => patchTextStyle({ shadow: { ...textStyle.shadow, color } })}
              />
            </InspectorField>
            <ValueSlider
              label="Blur"
              min={0}
              max={100}
              value={textStyle.shadow.blur}
              onChange={(blur) => patchTextStyle({ shadow: { ...textStyle.shadow, blur } })}
              display={formatPx(textStyle.shadow.blur)}
            />
            <InspectorSection.Row columns={2}>
              <NumberField
                aria-label="Offset X"
                min={-128}
                max={128}
                value={textStyle.shadow.offsetX}
                onValueChange={(offsetX) => patchTextStyle({ shadow: { ...textStyle.shadow, offsetX } })}
              >
                <FieldPrefix>X</FieldPrefix>
              </NumberField>
              <NumberField
                aria-label="Offset Y"
                min={-128}
                max={128}
                value={textStyle.shadow.offsetY}
                onValueChange={(offsetY) => patchTextStyle({ shadow: { ...textStyle.shadow, offsetY } })}
              >
                <FieldPrefix>Y</FieldPrefix>
              </NumberField>
            </InspectorSection.Row>
          </InspectorSection.Body>
        </InspectorSection>
        <InspectorSection enabled={textStyle.background.opacity > 0} onEnabledChange={setBackgroundVisible}>
          <InspectorSection.Header>Background</InspectorSection.Header>
          <InspectorSection.Body>
            <InspectorField label="Color">
              <ColorField
                {...COLOR_FIELD}
                value={textStyle.background.color}
                onValueChange={(color) => patchTextStyle({ background: { ...textStyle.background, color } })}
              />
            </InspectorField>
            <ValueSlider
              label="Opacity"
              min={1}
              max={100}
              value={Math.round(textStyle.background.opacity * 100)}
              onChange={(value) => patchTextStyle({ background: { ...textStyle.background, opacity: value / 100 } })}
              display={formatPercent(Math.round(textStyle.background.opacity * 100))}
            />
          </InspectorSection.Body>
        </InspectorSection>
      </>}
      {supportsColorCorrection(selectedSource) && <InspectorSection id="color-correction">
        <InspectorSection.Header>Color correction</InspectorSection.Header>
        <InspectorSection.Body>
          <ValueSlider
            label="Brightness"
            min={0}
            max={200}
            value={selectedFilters.brightness}
            onChange={(brightness) => patchFilters({ brightness })}
            display={formatPercent(selectedFilters.brightness)}
          />
          <ValueSlider
            label="Contrast"
            min={0}
            max={200}
            value={selectedFilters.contrast}
            onChange={(contrast) => patchFilters({ contrast })}
            display={formatPercent(selectedFilters.contrast)}
          />
          <ValueSlider
            label="Saturation"
            min={0}
            max={200}
            value={selectedFilters.saturation}
            onChange={(saturation) => patchFilters({ saturation })}
            display={formatPercent(selectedFilters.saturation)}
          />
          <ValueSlider
            label="Opacity"
            min={0}
            max={100}
            value={selectedFilters.opacity}
            onChange={(opacity) => patchFilters({ opacity })}
            display={formatPercent(selectedFilters.opacity)}
          />
          <ValueSlider
            label="Blur"
            min={0}
            max={20}
            value={selectedFilters.blur}
            onChange={(blur) => patchFilters({ blur })}
            display={formatPx(selectedFilters.blur)}
          />
        </InspectorSection.Body>
      </InspectorSection>}
      {supportsChromaKey(selectedSource) && <InspectorSection enabled={selectedChromaKey.enabled} onEnabledChange={(enabled) => patchChromaKey({ enabled })}>
        <InspectorSection.Header>Chroma key</InspectorSection.Header>
        <InspectorSection.Body>
          <InspectorField label="Key color">
            <ColorField
              {...COLOR_FIELD}
              value={selectedChromaKey.keyColor}
              onValueChange={(keyColor) => patchChromaKey({ keyColor })}
            />
          </InspectorField>
          <ValueSlider
            label="Similarity"
            min={0}
            max={100}
            value={selectedChromaKey.similarity}
            onChange={(similarity) => patchChromaKey({ similarity })}
            display={selectedChromaKey.similarity}
          />
          <ValueSlider
            label="Smoothness"
            min={0}
            max={100}
            value={selectedChromaKey.smoothness}
            onChange={(smoothness) => patchChromaKey({ smoothness })}
            display={selectedChromaKey.smoothness}
          />
        </InspectorSection.Body>
      </InspectorSection>}
      {supportsPlaybackRestart(selectedSource) && <InspectorSection id="playback">
        <InspectorSection.Header>Playback</InspectorSection.Header>
        <InspectorSection.Body>
          {selectedSource.kind === 'media' && <>
            <Label.sm tone="muted" role="status" aria-live="polite">{playbackInProgram ? 'Program playback' : 'Starts in Program'}</Label.sm>
            <PlaybackButtons playback={playbackInProgram && mediaElements.has(selectedSource.id) ? mediaPlayback ?? { paused: true, ended: false } : null} {...playbackActions} />
          </>}
          {selectedSource.kind === 'online-video' && <OnlineVideoButtons source={selectedSource} {...playbackActions} />}
          {(selectedSource.kind === 'media' || selectedSource.kind === 'online-video') && <>
            <Checkbox label="Loop" checked={selectedSource.loop ?? false} onCheckedChange={(loop) => patchSource({ loop })} />
            <Checkbox label="Show nothing when playback ends" checked={selectedSource.showNothingWhenPlaybackEnds ?? true} onCheckedChange={(showNothingWhenPlaybackEnds) => patchSource({ showNothingWhenPlaybackEnds })} />
          </>}
          {selectedSource.kind === 'slideshow' && <>
            <SlideshowAutoAdvance source={selectedSource} onUpdate={updateSource} />
            <InspectorField label="Duration">
              <NumberField
                min={1}
                max={600}
                value={selectedSource.slideshowIntervalSeconds ?? 5}
                onValueChange={(seconds) => patchSource({ slideshowIntervalSeconds: clampInt(seconds, 1, 600) })}
              >
                <FieldSuffix>s</FieldSuffix>
              </NumberField>
            </InspectorField>
            <Checkbox label="Loop" checked={selectedSource.slideshowLoop ?? true} onCheckedChange={(slideshowLoop) => patchSource({ slideshowLoop })} />
          </>}
          {supportsPlaybackRestart(selectedSource) && <Checkbox label="Reset when entering Program" checked={selectedSource.restartPlaybackWhenActive === true} onCheckedChange={(restartPlaybackWhenActive) => patchSource({ restartPlaybackWhenActive })} />}
        </InspectorSection.Body>
      </InspectorSection>}
      {audioSettingsVisible && <InspectorSection id="audio">
        <InspectorSection.Header>Audio</InspectorSection.Header>
        <InspectorSection.Body>
          <InspectorSection.Row>
            <ValueSlider
              label="Volume"
              min={0}
              max={200}
              value={Math.round(selectedSource.muted ? 0 : selectedSource.volume * 100)}
              onChange={(value) => updateSourceSettings(selectedSource.id, { volume: value / 100, muted: false })}
              display={formatPercent(Math.round(selectedSource.muted ? 0 : selectedSource.volume * 100))}
            />
            <Tooltip content={selectedSource.muted ? 'Unmute source' : 'Mute source'}><Button.Icon variant="ghost" size="md" label="Mute source" pressed={selectedSource.muted} onClick={() => updateSourceSettings(selectedSource.id, { volume: selectedSource.volume, muted: !selectedSource.muted })}>{selectedSource.muted ? <SpeakerSlash /> : <SpeakerHigh />}</Button.Icon></Tooltip>
          </InspectorSection.Row>
          <ValueSlider
            label="Balance"
            min={-100}
            max={100}
            fillFrom={0}
            value={Math.round((selectedSource.balance ?? 0) * 100)}
            onChange={(value) => patchSource({ balance: value / 100 })}
            display={formatBalance(Math.round((selectedSource.balance ?? 0) * 100))}
          />
          <InspectorField label="Monitoring">
            <Select
              value={audioMonitoring}
              onValueChange={(monitoring) => updateSourceMonitoring(selectedSource.id, monitoring)}
            >
              {MONITORING_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </InspectorField>
        </InspectorSection.Body>
      </InspectorSection>}
      {audioSettingsVisible && <>
        <InspectorSection id="audio-tracks">
          <InspectorSection.Header>Audio tracks</InspectorSection.Header>
          <InspectorSection.Body>
            <InspectorSection.Row columns={3}>{AUDIO_TRACKS.map((track) => <Checkbox key={track} label={`Track ${track}`} checked={(selectedSource.audioTracks ?? [1]).includes(track)} onCheckedChange={(enabled) => updateSourceAudioTrack(selectedSource.id, track, enabled)} />)}</InspectorSection.Row>
          </InspectorSection.Body>
        </InspectorSection>
        <InspectorSection id="audio-filters">
          <InspectorSection.Header>Audio filters</InspectorSection.Header>
          <InspectorSection.Body>
            <ValueSlider
              label="Gain"
              min={-30}
              max={30}
              step={0.5}
              fillFrom={0}
              value={af?.gainDb ?? 0}
              onChange={(gainDb) => patchAudioFilters({ gainDb })}
              display={formatDb(af?.gainDb ?? 0)}
            />
            {selectedSource.kind === 'microphone' && <Checkbox label="Noise suppression" checked={af?.noiseSuppression ?? false} onCheckedChange={(noiseSuppression) => patchAudioFilters({ noiseSuppression })} />}
            <Checkbox label="Noise gate" checked={af?.noiseGate ?? false} onCheckedChange={(noiseGate) => patchAudioFilters({ noiseGate })} />
            {af?.noiseGate && <>
              <ValueSlider
                label="Gate opens"
                min={-80}
                max={0}
                value={gateOpen}
                onChange={(noiseGateOpenThresholdDb) => patchAudioFilters({ noiseGateOpenThresholdDb })}
                display={formatDb(gateOpen)}
              />
              <ValueSlider
                label="Gate closes"
                min={-80}
                max={gateOpen}
                value={af?.noiseGateCloseThresholdDb ?? -32}
                onChange={(noiseGateCloseThresholdDb) => patchAudioFilters({ noiseGateCloseThresholdDb })}
                display={formatDb(af?.noiseGateCloseThresholdDb ?? -32)}
              />
              <ValueSlider
                label="Attack"
                min={1}
                max={100}
                value={af?.noiseGateAttackMs ?? 10}
                onChange={(noiseGateAttackMs) => patchAudioFilters({ noiseGateAttackMs })}
                display={formatMs(af?.noiseGateAttackMs ?? 10)}
              />
              <ValueSlider
                label="Hold"
                min={0}
                max={1000}
                step={10}
                value={af?.noiseGateHoldMs ?? 150}
                onChange={(noiseGateHoldMs) => patchAudioFilters({ noiseGateHoldMs })}
                display={formatMs(af?.noiseGateHoldMs ?? 150)}
              />
              <ValueSlider
                label="Release"
                min={10}
                max={1000}
                step={10}
                value={af?.noiseGateReleaseMs ?? 250}
                onChange={(noiseGateReleaseMs) => patchAudioFilters({ noiseGateReleaseMs })}
                display={formatMs(af?.noiseGateReleaseMs ?? 250)}
              />
            </>}
            <Checkbox label="Expander" checked={af?.expander ?? false} onCheckedChange={(expander) => patchAudioFilters({ expander })} />
            {af?.expander && <>
              <ValueSlider
                label="Threshold"
                min={-80}
                max={0}
                value={af?.expanderThresholdDb ?? -40}
                onChange={(expanderThresholdDb) => patchAudioFilters({ expanderThresholdDb })}
                display={formatDb(af?.expanderThresholdDb ?? -40)}
              />
              <ValueSlider
                label="Ratio"
                min={1}
                max={10}
                step={0.5}
                value={af?.expanderRatio ?? 2}
                onChange={(expanderRatio) => patchAudioFilters({ expanderRatio })}
                display={formatRatio(af?.expanderRatio ?? 2)}
              />
              <ValueSlider
                label="Attack"
                min={1}
                max={100}
                value={af?.expanderAttackMs ?? 10}
                onChange={(expanderAttackMs) => patchAudioFilters({ expanderAttackMs })}
                display={formatMs(af?.expanderAttackMs ?? 10)}
              />
              <ValueSlider
                label="Release"
                min={10}
                max={1000}
                step={10}
                value={af?.expanderReleaseMs ?? 150}
                onChange={(expanderReleaseMs) => patchAudioFilters({ expanderReleaseMs })}
                display={formatMs(af?.expanderReleaseMs ?? 150)}
              />
            </>}
            <Checkbox label="Compressor" checked={af?.compressor ?? false} onCheckedChange={(compressor) => patchAudioFilters({ compressor })} />
            {af?.compressor && <>
              <ValueSlider
                label="Threshold"
                min={-60}
                max={0}
                value={af?.compressorThresholdDb ?? -18}
                onChange={(compressorThresholdDb) => patchAudioFilters({ compressorThresholdDb })}
                display={formatDb(af?.compressorThresholdDb ?? -18)}
              />
              <ValueSlider
                label="Ratio"
                min={1}
                max={20}
                step={1}
                value={af?.compressorRatio ?? 4}
                onChange={(compressorRatio) => patchAudioFilters({ compressorRatio })}
                display={formatRatio(af?.compressorRatio ?? 4)}
              />
            </>}
            <Checkbox label="Limiter" checked={af?.limiter ?? false} onCheckedChange={(limiter) => patchAudioFilters({ limiter })} />
          </InspectorSection.Body>
        </InspectorSection>
      </>}
    </InspectorSections>
  );
}
