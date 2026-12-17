import { useCallback, useSyncExternalStore } from 'react';
import { AlignBottomSimple, AlignCenterVerticalSimple, AlignTopSimple, Pause, Play, SpeakerHigh, SpeakerSlash, Square, Trash } from '@phosphor-icons/react';
import { Button, Checkbox, ColorField, InspectorSection, Label, NumberField, Body, SegmentedControl, Select, Slider, Textarea, TextField, ToggleGroup, Tooltip, ArrowCounterClockwise, CaretDown, CaretUp, Plus, TextAlignCenter, TextAlignLeft, TextAlignRight, TextB, TextItalic, X } from '@lumacast/ui';
import { canReferenceScene, WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE, captureAudioApplicationName, captureAudioModeForSource, supportsApplicationAudioCapture, textFontFamiliesForPlatform, type DesktopAudioCaptureMode, type StreamPlatform, AUDIO_TRACKS, CAMERA_FRAME_RATE_OPTIONS, CAMERA_RESOLUTION_OPTIONS, type AudioFilters, type AudioMonitoring, type AudioTrack, type CameraFrameRatePreset, type CaptureCursorMode, type ChromaKeyFilter, type SourceCrop, type SourceFilters, type StreamProject, type StreamScene, type StreamSource, type StreamTextStyle, defaultAudioMonitoring } from '@lumacast/stream-model';
import { sourceIcon, supportsSourceTransform } from '../source/source-ui';
import { getSlidePlaybackRevision, isSlidePlaybackManuallyPaused, setSourceSlideshowAutoAdvance, subscribeSlidePlayback } from '../source/slideshow';
import { explicitAudioInputDevices, type InputCaptureKind, type InputDeviceOption } from '../features/capture';
import { FieldPrefix, FieldSuffix, PropertyField, SourcePropertySection, SourcePropertySections } from './source-property-section';
import { SourceTransformSection } from './source-transform-section';

/** Shared props of every colour row: inline label, opaque hex. */
const COLOR_FIELD = { allowAlpha: false } as const;

const CURSOR_OPTIONS: ReadonlyArray<{ value: CaptureCursorMode; label: string }> = [
  { value: 'always', label: 'Always' },
  { value: 'motion', label: 'Only when moving' },
  { value: 'never', label: 'Never' },
];
const MONITORING_OPTIONS: ReadonlyArray<{ value: AudioMonitoring; label: string }> = [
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
  if (source.kind === 'host-feed') return 'App Output';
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
    <NumberField
      size="lg"
      min={0}
      max={16384}
      step={1}
      precision={0}
      aria-label={label}
      className="flex-1"
      value={selectedCrop[side]}
      onValueChange={(value) => updateSourceCrop(selectedSource.id, { [side]: clampInt(value, 0, 16384) })}
    >
      <FieldPrefix>{label}</FieldPrefix>
      <FieldSuffix>px</FieldSuffix>
    </NumberField>
  );
  const gateOpen = af?.noiseGateOpenThresholdDb ?? -26;
  const mediaPlayback = selectedSource.kind === 'media' ? mediaPlaybackStates[selectedSource.id] : undefined;
  const programPlaybackPaused = mediaPlayback?.paused !== false || mediaPlayback?.ended === true;
  const programPlaybackToggleLabel = mediaPlayback?.ended ? 'Replay' : programPlaybackPaused ? 'Play' : 'Pause';

  return (
    <SourcePropertySections>
      <div className="flex h-row-lg items-center gap-2 border-b border-secondary px-2">
        <span className="shrink-0 text-tertiary *:size-icon-md">{sourceIcon(selectedSource.kind, selectedSource.mediaKind)}</span>
        <Label.sm tone="primary" className="min-w-0 truncate" title={selectedSource.name}>{selectedSource.name}</Label.sm>
        <Label.sm tone="muted" className="shrink-0">{sourceTypeLabel(selectedSource)}</Label.sm>
        <Button.Icon variant="ghost" size="md" className="ml-auto" label="Remove source" onClick={onRemove}><Trash /></Button.Icon>
      </div>
      {hasSourceConfiguration(selectedSource) && <SourcePropertySection id="source" title="Source">
        {selectedSource.kind === 'group' && <PropertyField label="Group name">
          <TextField
            maxLength={120}
            commitOn="change"
            value={selectedSource.name}
            onValueChange={(name) => patchSource({ name })}
          />
        </PropertyField>}
        {selectedSource.kind === 'scene' && <PropertyField label="Scene">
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
        </PropertyField>}
        {(selectedSource.kind === 'camera' || selectedSource.kind === 'microphone') && <PropertyField label="Device" disabled={working}>
          <Select
            disabled={working}
            value={selectedSource.deviceId ?? ''}
            onValueChange={(deviceId) => onSwitchInputDevice(selectedSource, deviceId || undefined)}
          >
            {[
              ...(selectedSource.deviceId && !inputDeviceOptions[selectedSource.kind].some((device) => device.deviceId === selectedSource.deviceId) ? [{ value: selectedSource.deviceId, label: `${selectedSource.name} (Unavailable)` }] : []),
              { value: '', label: 'Default Device' },
              ...inputDeviceOptions[selectedSource.kind].map((device) => ({ value: device.deviceId, label: device.label })),
            ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
          </Select>
        </PropertyField>}
        {selectedSource.kind === 'camera' && <>
          <Checkbox label="Capture audio" checked={selectedSource.captureAudioEnabled === true} disabled={working} onCheckedChange={(captureAudioEnabled) => onUpdateCameraAudioSettings(selectedSource, { captureAudioEnabled, audioDeviceId: selectedSource.audioDeviceId })} />
          {selectedSource.captureAudioEnabled === true && <PropertyField label="Audio input" disabled={working}>
            <Select
              disabled={working}
              value={selectedSource.audioDeviceId ?? ''}
              onValueChange={(audioDeviceId) => onUpdateCameraAudioSettings(selectedSource, { captureAudioEnabled: true, audioDeviceId: audioDeviceId || undefined })}
            >
              {[
                ...(selectedSource.audioDeviceId && !inputDeviceOptions.microphone.some((device) => device.deviceId === selectedSource.audioDeviceId) ? [{ value: selectedSource.audioDeviceId, label: 'Saved audio input (Unavailable)' }] : []),
                { value: '', label: 'Select an audio input' },
                ...explicitAudioInputDevices(inputDeviceOptions.microphone).map((device) => ({ value: device.deviceId, label: device.label })),
              ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </PropertyField>}
          <PropertyField label="Resolution" disabled={working}>
            <Select
              disabled={working}
              value={selectedSource.cameraResolution ?? 'device-default'}
              onValueChange={(cameraResolution) => onUpdateCameraCaptureSettings(selectedSource, { cameraResolution })}
            >
              {CAMERA_RESOLUTION_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </PropertyField>
          <PropertyField label="FPS" disabled={working}>
            <Select
              disabled={working}
              value={selectedSource.cameraFrameRate === undefined ? '' : String(selectedSource.cameraFrameRate)}
              onValueChange={(rate) => onUpdateCameraCaptureSettings(selectedSource, { cameraFrameRate: rate ? Number(rate) as CameraFrameRatePreset : undefined })}
            >
              {[
                { value: '', label: 'Device Default' },
                ...CAMERA_FRAME_RATE_OPTIONS.map((rate) => ({ value: String(rate), label: `${rate} FPS` })),
              ].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </PropertyField>
        </>}
        {selectedSource.kind === 'ndi' && <>
          <PropertyField label="NDI source">
            <TextField value={selectedSource.ndiSourceName ?? ''} readOnly onValueChange={() => undefined} />
          </PropertyField>
          <Checkbox label="Capture audio" checked={selectedSource.captureAudioEnabled !== false} onCheckedChange={(enabled) => updateSource(selectedSource.id, (current) => ({ ...current, captureAudioEnabled: enabled }))} />
          <Button onClick={() => onReconnectNdi?.(selectedSource)}>Reconnect NDI source</Button>
        </>}
        {selectedSource.kind === 'desktop-audio' && !runtimesSnapshot.has(selectedSource.id) && desktopAudioMode !== 'unavailable' && <Button disabled={working} onClick={() => desktopAudioMode === 'system-tap' ? onAddSystemAudioCapture(selectedSource.id) : onOpenCapturePicker('audio', selectedSource.id)}>Start Capture</Button>}
        {selectedSource.kind === 'application-audio' && <>
          <Button disabled={working} onClick={() => onOpenApplicationAudioPicker(selectedSource.id)}>{runtimesSnapshot.has(selectedSource.id) ? 'Change Application' : 'Reconnect Application'}</Button>
          <PropertyField label="Path">
            <TextField
              readOnly
              value={selectedSource.applicationPath ?? ''}
              onValueChange={() => undefined}
            />
          </PropertyField>
        </>}
        {(selectedSource.kind === 'display' || selectedSource.kind === 'window') && <>
          <Button disabled={working} onClick={() => onOpenCapturePicker(selectedSource.kind === 'display' ? 'screen' : 'window', selectedSource.id)}>{runtimesSnapshot.has(selectedSource.id) ? 'Change Capture' : 'Reconnect Capture'}</Button>
          {selectedSource.kind === 'window' && <>
            <Checkbox label="Capture audio" checked={false} disabled onCheckedChange={() => undefined} />
            <Body.sm tone="muted">{WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE}</Body.sm>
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
              <Label.sm tone="secondary">{captureAudioModeForSource(selectedSource, platform) === 'system'
                ? 'System audio'
                : captureAudioApplicationName(selectedSource.captureAudioApplicationPath) ?? 'Application audio'}</Label.sm>
              <Button disabled={working} onClick={() => onOpenCapturePicker(selectedSource.kind === 'display' ? 'screen' : 'window', selectedSource.id)}>Change audio</Button>
            </div>}
          </>}
          <PropertyField label="Cursor" disabled={working}>
            <Select
              disabled={working}
              value={selectedSource.cursorMode ?? 'motion'}
              onValueChange={(cursorMode) => onUpdateCaptureCursorMode(selectedSource.id, cursorMode)}
            >
              {CURSOR_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </PropertyField>
        </>}
        {selectedSource.kind === 'browser' && <>
          <PropertyField label="URL">
            <TextField readOnly value={selectedSource.url ?? ''} onValueChange={() => undefined} />
          </PropertyField>
          <Checkbox label="Capture Audio" checked={selectedSource.browserAudioEnabled ?? false} onCheckedChange={(enabled) => updateBrowserAudio(selectedSource.id, enabled)} />
        </>}
      </SourcePropertySection>}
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
      {supportsChromaKey(selectedSource) && <SourcePropertySection id="crop" title="Crop">
        <InspectorSection.Row columns={2}>{cropField('top', 'Top')}{cropField('bottom', 'Bottom')}</InspectorSection.Row>
        <InspectorSection.Row columns={2}>{cropField('left', 'Left')}{cropField('right', 'Right')}</InspectorSection.Row>
      </SourcePropertySection>}
      {selectedSource.kind === 'text' && textStyle && <SourcePropertySection id="text" title="Text">
        <Textarea
          rows={3}
          commitOn="change"
          aria-label="Text"
          value={selectedSource.text ?? ''}
          onValueChange={(text) => patchSource({ text })}
        />
        <Select aria-label="Font" value={textStyle.fontFamily} onValueChange={(fontFamily) => patchTextStyle({ fontFamily })}>
          {[...new Set([textStyle.fontFamily, ...textFontFamiliesForPlatform(platform)])].map((font) => <Select.Option key={font} value={font}>{font}</Select.Option>)}
        </Select>
        <div className="grid grid-cols-2 gap-1">
          <NumberField aria-label="Size" min={1} max={512} value={textStyle.fontSize} onValueChange={(fontSize) => patchTextStyle({ fontSize })}>
            <FieldPrefix>Size</FieldPrefix>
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
        </div>
        <PropertyField label="Color">
          <ColorField {...COLOR_FIELD} value={selectedSource.color ?? '#ffffff'} onValueChange={(color) => patchSource({ color })} />
        </PropertyField>
      </SourcePropertySection>}
      {selectedSource.kind === 'text' && textStyle && <>
        <SourcePropertySection id="text-outline" title="Outline">
          <Checkbox label="Enabled" checked={textStyle.outline.enabled} onCheckedChange={(enabled) => patchTextStyle({ outline: { ...textStyle.outline, enabled } })} />
          {textStyle.outline.enabled && <>
            <PropertyField label="Color">
              <ColorField
                {...COLOR_FIELD}
                value={textStyle.outline.color}
                onValueChange={(color) => patchTextStyle({ outline: { ...textStyle.outline, color } })}
              />
            </PropertyField>
            <Slider
              label="Width"
              min={0}
              max={32}
              value={textStyle.outline.width}
              onValueChange={(width) => patchTextStyle({ outline: { ...textStyle.outline, width } })}
            >
              <Slider.Value>{formatPx(textStyle.outline.width)}</Slider.Value>
            </Slider>
          </>}
        </SourcePropertySection>
        <SourcePropertySection id="text-shadow" title="Drop shadow">
          <Checkbox label="Enabled" checked={textStyle.shadow.enabled} onCheckedChange={(enabled) => patchTextStyle({ shadow: { ...textStyle.shadow, enabled } })} />
          {textStyle.shadow.enabled && <>
            <PropertyField label="Color">
              <ColorField
                {...COLOR_FIELD}
                value={textStyle.shadow.color}
                onValueChange={(color) => patchTextStyle({ shadow: { ...textStyle.shadow, color } })}
              />
            </PropertyField>
            <Slider
              label="Blur"
              min={0}
              max={100}
              value={textStyle.shadow.blur}
              onValueChange={(blur) => patchTextStyle({ shadow: { ...textStyle.shadow, blur } })}
            >
              <Slider.Value>{formatPx(textStyle.shadow.blur)}</Slider.Value>
            </Slider>
            <PropertyField label="Offset X">
              <NumberField
                min={-128}
                max={128}
                value={textStyle.shadow.offsetX}
                onValueChange={(offsetX) => patchTextStyle({ shadow: { ...textStyle.shadow, offsetX } })}
              />
            </PropertyField>
            <PropertyField label="Offset Y">
              <NumberField
                min={-128}
                max={128}
                value={textStyle.shadow.offsetY}
                onValueChange={(offsetY) => patchTextStyle({ shadow: { ...textStyle.shadow, offsetY } })}
              />
            </PropertyField>
          </>}
        </SourcePropertySection>
        <SourcePropertySection id="text-background" title="Background">
          <PropertyField label="Color">
            <ColorField
              {...COLOR_FIELD}
              value={textStyle.background.color}
              onValueChange={(color) => patchTextStyle({ background: { ...textStyle.background, color } })}
            />
          </PropertyField>
          <Slider
            label="Opacity"
            min={0}
            max={100}
            value={Math.round(textStyle.background.opacity * 100)}
            onValueChange={(value) => patchTextStyle({ background: { ...textStyle.background, opacity: value / 100 } })}
          >
            <Slider.Value>{formatPercent(Math.round(textStyle.background.opacity * 100))}</Slider.Value>
          </Slider>
        </SourcePropertySection>
      </>}
      {supportsPlaybackRestart(selectedSource) && <SourcePropertySection id="playback" title="Playback">
        {selectedSource.kind === 'media' && <>
          <Label.sm tone="muted" role="status" aria-live="polite">{playbackInProgram ? 'Program playback' : 'Starts in Program'}</Label.sm>
          <InspectorSection.Row>
            <Button className="flex-1" disabled={!playbackInProgram || !mediaElements.has(selectedSource.id)} onClick={() => onTogglePlayback(selectedSource.id)}>{programPlaybackPaused ? <Play className="size-icon-sm" /> : <Pause className="size-icon-sm" />}{programPlaybackToggleLabel}</Button>
            <Button className="flex-1" disabled={!playbackInProgram || !mediaElements.has(selectedSource.id)} onClick={() => onRestartPlayback(selectedSource.id)}><ArrowCounterClockwise className="size-icon-sm" />Restart</Button>
            <Button className="flex-1" disabled={!playbackInProgram || !mediaElements.has(selectedSource.id)} onClick={() => onStopPlayback(selectedSource.id)}><Square className="size-icon-sm" />Stop</Button>
          </InspectorSection.Row>
          <Checkbox label="Loop" checked={selectedSource.loop ?? false} onCheckedChange={(loop) => patchSource({ loop })} />
          <Checkbox label="Show nothing when playback ends" checked={selectedSource.showNothingWhenPlaybackEnds ?? true} onCheckedChange={(showNothingWhenPlaybackEnds) => patchSource({ showNothingWhenPlaybackEnds })} />
        </>}
        {selectedSource.kind === 'slideshow' && <>
          <SlideshowAutoAdvance source={selectedSource} onUpdate={updateSource} />
          <PropertyField label="Duration">
            <NumberField
              min={1}
              max={600}
              value={selectedSource.slideshowIntervalSeconds ?? 5}
              onValueChange={(seconds) => patchSource({ slideshowIntervalSeconds: clampInt(seconds, 1, 600) })}
            >
              <FieldSuffix>s</FieldSuffix>
            </NumberField>
          </PropertyField>
          <Checkbox label="Loop" checked={selectedSource.slideshowLoop ?? true} onCheckedChange={(slideshowLoop) => patchSource({ slideshowLoop })} />
          <div className="slideshow-list" aria-label="Slideshow images">{(selectedSource.slideshowImages ?? []).map((image, index) => <div className="slideshow-image-row" key={image.assetId}>
            <span title={image.name}>{index + 1}. {image.name}</span>
            <div><Button.Icon variant="ghost" size="sm" label={`Move ${image.name} up`} disabled={index === 0} onClick={() => moveSlideshowImage(selectedSource.id, index, -1)}><CaretUp /></Button.Icon><Button.Icon variant="ghost" size="sm" label={`Move ${image.name} down`} disabled={index === (selectedSource.slideshowImages?.length ?? 0) - 1} onClick={() => moveSlideshowImage(selectedSource.id, index, 1)}><CaretDown /></Button.Icon><Button.Icon variant="ghost" size="sm" label={`Remove ${image.name}`} disabled={(selectedSource.slideshowImages?.length ?? 0) <= 1} onClick={() => removeSlideshowImage(selectedSource.id, index)}><X /></Button.Icon></div>
          </div>)}</div>
          <Button fullWidth disabled={working || (selectedSource.slideshowImages?.length ?? 0) >= 100} onClick={() => addSlideshowImage(selectedSource.id)}><Plus className="size-icon-sm" />Add Images</Button>
        </>}
        {supportsPlaybackRestart(selectedSource) && <Checkbox label="Reset when entering Program" checked={selectedSource.restartPlaybackWhenActive === true} onCheckedChange={(restartPlaybackWhenActive) => patchSource({ restartPlaybackWhenActive })} />}
      </SourcePropertySection>}
      {audioSettingsVisible && <SourcePropertySection id="audio" title="Audio">
        <InspectorSection.Row>
          <Slider
            label="Volume"
            min={0}
            max={200}
            value={Math.round(selectedSource.muted ? 0 : selectedSource.volume * 100)}
            onValueChange={(value) => updateSourceSettings(selectedSource.id, { volume: value / 100, muted: false })}
          >
            <Slider.Value>{formatPercent(Math.round(selectedSource.muted ? 0 : selectedSource.volume * 100))}</Slider.Value>
          </Slider>
          <Tooltip content={selectedSource.muted ? 'Unmute source' : 'Mute source'}><Button.Icon variant="ghost" size="md" label="Mute source" pressed={selectedSource.muted} onClick={() => updateSourceSettings(selectedSource.id, { volume: selectedSource.volume, muted: !selectedSource.muted })}>{selectedSource.muted ? <SpeakerSlash /> : <SpeakerHigh />}</Button.Icon></Tooltip>
        </InspectorSection.Row>
        <Slider
          label="Balance"
          min={-100}
          max={100}
          fillFrom={0}
          value={Math.round((selectedSource.balance ?? 0) * 100)}
          onValueChange={(value) => patchSource({ balance: value / 100 })}
        >
          <Slider.Value>{formatBalance(Math.round((selectedSource.balance ?? 0) * 100))}</Slider.Value>
        </Slider>
        <PropertyField label="Monitoring">
          <Select
            value={audioMonitoring}
            onValueChange={(monitoring) => updateSourceMonitoring(selectedSource.id, monitoring)}
          >
            {MONITORING_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
          </Select>
        </PropertyField>
      </SourcePropertySection>}
      {audioSettingsVisible && <>
        <SourcePropertySection id="audio-tracks" title="Audio tracks">
          <div className="grid grid-cols-3 gap-2">{AUDIO_TRACKS.map((track) => <Checkbox key={track} label={`Track ${track}`} checked={(selectedSource.audioTracks ?? [1]).includes(track)} onCheckedChange={(enabled) => updateSourceAudioTrack(selectedSource.id, track, enabled)} />)}</div>
        </SourcePropertySection>
        <SourcePropertySection id="audio-filters" title="Audio filters">
          <Slider
            label="Gain"
            min={-30}
            max={30}
            step={0.5}
            fillFrom={0}
            value={af?.gainDb ?? 0}
            onValueChange={(gainDb) => patchAudioFilters({ gainDb })}
          >
            <Slider.Value>{formatDb(af?.gainDb ?? 0)}</Slider.Value>
          </Slider>
          {selectedSource.kind === 'microphone' && <Checkbox label="Noise suppression" checked={af?.noiseSuppression ?? false} onCheckedChange={(noiseSuppression) => patchAudioFilters({ noiseSuppression })} />}
          <Checkbox label="Noise gate" checked={af?.noiseGate ?? false} onCheckedChange={(noiseGate) => patchAudioFilters({ noiseGate })} />
          {af?.noiseGate && <>
            <Slider
              label="Gate opens"
              min={-80}
              max={0}
              value={gateOpen}
              onValueChange={(noiseGateOpenThresholdDb) => patchAudioFilters({ noiseGateOpenThresholdDb })}
            >
              <Slider.Value>{formatDb(gateOpen)}</Slider.Value>
            </Slider>
            <Slider
              label="Gate closes"
              min={-80}
              max={gateOpen}
              value={af?.noiseGateCloseThresholdDb ?? -32}
              onValueChange={(noiseGateCloseThresholdDb) => patchAudioFilters({ noiseGateCloseThresholdDb })}
            >
              <Slider.Value>{formatDb(af?.noiseGateCloseThresholdDb ?? -32)}</Slider.Value>
            </Slider>
            <Slider
              label="Attack"
              min={1}
              max={100}
              value={af?.noiseGateAttackMs ?? 10}
              onValueChange={(noiseGateAttackMs) => patchAudioFilters({ noiseGateAttackMs })}
            >
              <Slider.Value>{formatMs(af?.noiseGateAttackMs ?? 10)}</Slider.Value>
            </Slider>
            <Slider
              label="Hold"
              min={0}
              max={1000}
              step={10}
              value={af?.noiseGateHoldMs ?? 150}
              onValueChange={(noiseGateHoldMs) => patchAudioFilters({ noiseGateHoldMs })}
            >
              <Slider.Value>{formatMs(af?.noiseGateHoldMs ?? 150)}</Slider.Value>
            </Slider>
            <Slider
              label="Release"
              min={10}
              max={1000}
              step={10}
              value={af?.noiseGateReleaseMs ?? 250}
              onValueChange={(noiseGateReleaseMs) => patchAudioFilters({ noiseGateReleaseMs })}
            >
              <Slider.Value>{formatMs(af?.noiseGateReleaseMs ?? 250)}</Slider.Value>
            </Slider>
          </>}
          <Checkbox label="Expander" checked={af?.expander ?? false} onCheckedChange={(expander) => patchAudioFilters({ expander })} />
          {af?.expander && <>
            <Slider
              label="Threshold"
              min={-80}
              max={0}
              value={af?.expanderThresholdDb ?? -40}
              onValueChange={(expanderThresholdDb) => patchAudioFilters({ expanderThresholdDb })}
            >
              <Slider.Value>{formatDb(af?.expanderThresholdDb ?? -40)}</Slider.Value>
            </Slider>
            <Slider
              label="Ratio"
              min={1}
              max={10}
              step={0.5}
              value={af?.expanderRatio ?? 2}
              onValueChange={(expanderRatio) => patchAudioFilters({ expanderRatio })}
            >
              <Slider.Value>{formatRatio(af?.expanderRatio ?? 2)}</Slider.Value>
            </Slider>
            <Slider
              label="Attack"
              min={1}
              max={100}
              value={af?.expanderAttackMs ?? 10}
              onValueChange={(expanderAttackMs) => patchAudioFilters({ expanderAttackMs })}
            >
              <Slider.Value>{formatMs(af?.expanderAttackMs ?? 10)}</Slider.Value>
            </Slider>
            <Slider
              label="Release"
              min={10}
              max={1000}
              step={10}
              value={af?.expanderReleaseMs ?? 150}
              onValueChange={(expanderReleaseMs) => patchAudioFilters({ expanderReleaseMs })}
            >
              <Slider.Value>{formatMs(af?.expanderReleaseMs ?? 150)}</Slider.Value>
            </Slider>
          </>}
          <Checkbox label="Compressor" checked={af?.compressor ?? false} onCheckedChange={(compressor) => patchAudioFilters({ compressor })} />
          {af?.compressor && <>
            <Slider
              label="Threshold"
              min={-60}
              max={0}
              value={af?.compressorThresholdDb ?? -18}
              onValueChange={(compressorThresholdDb) => patchAudioFilters({ compressorThresholdDb })}
            >
              <Slider.Value>{formatDb(af?.compressorThresholdDb ?? -18)}</Slider.Value>
            </Slider>
            <Slider
              label="Ratio"
              min={1}
              max={20}
              step={1}
              value={af?.compressorRatio ?? 4}
              onValueChange={(compressorRatio) => patchAudioFilters({ compressorRatio })}
            >
              <Slider.Value>{formatRatio(af?.compressorRatio ?? 4)}</Slider.Value>
            </Slider>
          </>}
          <Checkbox label="Limiter" checked={af?.limiter ?? false} onCheckedChange={(limiter) => patchAudioFilters({ limiter })} />
        </SourcePropertySection>
      </>}
      {selectedSource.kind === 'color' && <SourcePropertySection id="color" title="Color">
        <PropertyField label="Color">
          <ColorField
            {...COLOR_FIELD}
            value={selectedSource.color ?? '#ffffff'}
            onValueChange={(color) => patchSource({ color })}
          />
        </PropertyField>
      </SourcePropertySection>}
      {selectedSource.kind !== 'group' && selectedSource.kind !== 'scene' && <SourcePropertySection id="color-correction" title="Color correction">
        <Slider
          label="Brightness"
          min={0}
          max={200}
          value={selectedFilters.brightness}
          onValueChange={(brightness) => patchFilters({ brightness })}
        >
          <Slider.Value>{formatPercent(selectedFilters.brightness)}</Slider.Value>
        </Slider>
        <Slider
          label="Contrast"
          min={0}
          max={200}
          value={selectedFilters.contrast}
          onValueChange={(contrast) => patchFilters({ contrast })}
        >
          <Slider.Value>{formatPercent(selectedFilters.contrast)}</Slider.Value>
        </Slider>
        <Slider
          label="Saturation"
          min={0}
          max={200}
          value={selectedFilters.saturation}
          onValueChange={(saturation) => patchFilters({ saturation })}
        >
          <Slider.Value>{formatPercent(selectedFilters.saturation)}</Slider.Value>
        </Slider>
        <Slider
          label="Opacity"
          min={0}
          max={100}
          value={selectedFilters.opacity}
          onValueChange={(opacity) => patchFilters({ opacity })}
        >
          <Slider.Value>{formatPercent(selectedFilters.opacity)}</Slider.Value>
        </Slider>
        <Slider
          label="Blur"
          min={0}
          max={20}
          value={selectedFilters.blur}
          onValueChange={(blur) => patchFilters({ blur })}
        >
          <Slider.Value>{formatPx(selectedFilters.blur)}</Slider.Value>
        </Slider>
      </SourcePropertySection>}
      {supportsChromaKey(selectedSource) && <SourcePropertySection id="chroma-key" title="Chroma key">
        <Checkbox label="Enabled" checked={selectedChromaKey.enabled} onCheckedChange={(enabled) => patchChromaKey({ enabled })} />
        {selectedChromaKey.enabled && <>
          <PropertyField label="Key color">
            <ColorField
              {...COLOR_FIELD}
              value={selectedChromaKey.keyColor}
              onValueChange={(keyColor) => patchChromaKey({ keyColor })}
            />
          </PropertyField>
          <Slider
            label="Similarity"
            min={0}
            max={100}
            value={selectedChromaKey.similarity}
            onValueChange={(similarity) => patchChromaKey({ similarity })}
          >
            <Slider.Value>{selectedChromaKey.similarity}</Slider.Value>
          </Slider>
          <Slider
            label="Smoothness"
            min={0}
            max={100}
            value={selectedChromaKey.smoothness}
            onValueChange={(smoothness) => patchChromaKey({ smoothness })}
          >
            <Slider.Value>{selectedChromaKey.smoothness}</Slider.Value>
          </Slider>
        </>}
      </SourcePropertySection>}
    </SourcePropertySections>
  );
}
