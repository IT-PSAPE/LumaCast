import { useContext, useEffect, useMemo, useState } from 'react';
import { Pause, Play, Square } from '@phosphor-icons/react';
import { Button, Field, Popover, Select, Slider, StatusDot, Toolbar, ArrowCounterClockwise, DotsThree, OverlayStackContext } from '@lumacast/ui';
import { MONITOR_TONES } from '../shared/monitor-tones';
import { stopToolbarRovingForIndependentControl } from '../shared/toolbar-keyboard';
import { runMediaPlaybackCommand, type MediaPlaybackCommand, type PreviewMediaPlaybackState } from './media-playback';
import { SlideControls } from './slide-controls';
import { isSlideSource, navigateSlidePlayback } from './slideshow';
import { getOriginSourceId, getSourceRuntimeId, type RuntimeSource } from './source-runtime';
import { sourceIcon } from './source-ui';
import type { StreamSource } from '@lumacast/stream-model';
import type { SourceStatus } from './source-availability';

type SourceScope = 'program' | 'preview' | 'shared';
type ScopeChoice = Exclude<SourceScope, 'shared'>;
type SourceChoiceKey = string;

interface SourceChoice {
  key: SourceChoiceKey;
  source: StreamSource | RuntimeSource;
  runtimeId: string;
  originId: string;
  scope: SourceScope;
  kindLabel: string;
}

interface MediaControlsProps {
  sources: readonly RuntimeSource[];
  /** Runtime source IDs currently visible in the live Program scene. */
  programSourceIds: ReadonlySet<string>;
  /** Runtime source IDs currently visible in the Preview scene. */
  previewSourceIds: ReadonlySet<string>;
  /** Visible editor copies retain each logical origin for isolated Preview actions. */
  previewSources: readonly StreamSource[];
  previewOriginSourceIds: ReadonlySet<string>;
  elements: ReadonlyMap<string, HTMLMediaElement>;
  playbackStates: Readonly<Record<string, { paused: boolean; ended: boolean }>>;
  previewElements: ReadonlyMap<string, HTMLMediaElement>;
  previewPlaybackStates: Readonly<Record<string, PreviewMediaPlaybackState>>;
  onStartPreview: (sourceId: string) => void;
  onTogglePreview: (sourceId: string) => void;
  onRestartPreview: (sourceId: string) => void;
  onStopPreview: (sourceId: string) => void;
  resourceStatuses: Readonly<Record<string, SourceStatus>>;
  onError: (message: string) => void;
  /** Somebody else controls what is on air: the Program transport and slides cannot be used. Preview still can. */
  programLocked?: boolean;
  /** Keep the controls behind one button, where the bar has no room for them. */
  collapsed?: boolean;
  slides: {
    sources: StreamSource[];
    selected: StreamSource | null;
    onSelect: (runtimeId: string) => void;
  };
}

function getKindLabel(source: StreamSource): string {
  if (source.kind === 'media') return source.mediaKind === 'audio' ? 'Audio' : 'Video';
  if (source.kind === 'slideshow') return 'Slideshow';
  if (source.kind === 'presentation') return 'Presentation';
  return source.kind;
}

function mediaPlaybackKey(runtimeId: string, scope: ScopeChoice, originId: string): SourceChoiceKey {
  return `${runtimeId}:${scope}:${scope === 'preview' ? originId : ''}`;
}

function makeChoice(
  source: StreamSource | RuntimeSource,
  scope: SourceScope,
  runtimeId: string,
  originId = getOriginSourceId(source),
): SourceChoice {
  return {
    key: isSlideSource(source) ? `${runtimeId}:slides`
      : scope === 'shared' ? `${runtimeId}:shared` : mediaPlaybackKey(runtimeId, scope, originId),
    source,
    runtimeId,
    originId,
    scope,
    kindLabel: getKindLabel(source),
  };
}

function sourceName(choice: SourceChoice): string {
  return choice.source.name;
}

function scopeLabel(scope: SourceScope): string {
  return scope === 'shared' ? 'Program and Preview' : scope === 'program' ? 'Program' : 'Preview';
}

function ScopeIndicator({ scope }: { scope: SourceScope }) {
  if (scope === 'shared') return <span className="inline-flex shrink-0 items-center gap-1" aria-label="Program and Preview">
    <StatusDot tone={MONITOR_TONES.program} label="Program" />
    <StatusDot tone={MONITOR_TONES.preview} label="Preview" />
  </span>;
  return <StatusDot tone={MONITOR_TONES[scope]} label={scopeLabel(scope)} />;
}

function formatMediaTime(seconds: number): string {
  if (seconds === Infinity) return 'LIVE';
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  return `${minutes}:${String(wholeSeconds % 60).padStart(2, '0')}`;
}

/** One source picker and the transport for its selected source and scope. */
export function MediaControls({
  sources, programSourceIds, previewSourceIds, previewSources, previewOriginSourceIds,
  elements, playbackStates, previewElements, previewPlaybackStates,
  onStartPreview, onTogglePreview, onRestartPreview, onStopPreview,
  resourceStatuses, onError, programLocked = false, collapsed = false, slides,
}: MediaControlsProps) {
  const overlays = useContext(OverlayStackContext);
  const choices = useMemo(() => {
    const choicesByKey = new Map<SourceChoiceKey, SourceChoice>();
    const previewCopiesByRuntime = new Map<string, StreamSource[]>();
    for (const source of previewSources) {
      const runtimeId = getSourceRuntimeId(source);
      if (!previewSourceIds.has(runtimeId)) continue;
      const originId = getOriginSourceId(source);
      if (!previewOriginSourceIds.has(originId)) continue;
      const copies = previewCopiesByRuntime.get(runtimeId) ?? [];
      copies.push(source);
      previewCopiesByRuntime.set(runtimeId, copies);
    }

    for (const source of sources) {
      const runtimeId = source.id;
      if (source.kind === 'media' && (source.mediaKind === 'audio' || source.mediaKind === 'video')) {
        if (programSourceIds.has(runtimeId)) {
          const choice = makeChoice(source, 'program', runtimeId);
          choicesByKey.set(choice.key, choice);
        }
        if (previewSourceIds.has(runtimeId)) {
          for (const previewCopy of previewCopiesByRuntime.get(runtimeId) ?? []) {
            const choice = makeChoice(previewCopy, 'preview', runtimeId, getOriginSourceId(previewCopy));
            choicesByKey.set(choice.key, choice);
          }
        }
      }
    }

    for (const source of slides.sources) {
      if (!isSlideSource(source)) continue;
      const runtimeId = getSourceRuntimeId(source);
      const inProgram = programSourceIds.has(runtimeId);
      const inPreview = previewSourceIds.has(runtimeId);
      if (!inProgram && !inPreview) continue;
      const choice = makeChoice(source, inProgram && inPreview ? 'shared' : inProgram ? 'program' : 'preview', runtimeId);
      choicesByKey.set(choice.key, choice);
    }

    return [...choicesByKey.values()];
  }, [sources, programSourceIds, previewSourceIds, previewSources, previewOriginSourceIds, slides.sources]);

  const defaultChoice = useMemo(() => {
    const programMedia = choices.find((choice) => choice.source.kind === 'media' && choice.scope === 'program');
    if (programMedia) return programMedia;
    const selectedSlideId = slides.selected ? getSourceRuntimeId(slides.selected) : null;
    return choices.find((choice) => choice.runtimeId === selectedSlideId)
      ?? choices.find((choice) => choice.scope === 'program')
      ?? choices[0]
      ?? null;
  }, [choices, slides.selected]);
  const [selectedKey, setSelectedKey] = useState<SourceChoiceKey>('');
  const selectedChoice = choices.find((choice) => choice.key === selectedKey) ?? defaultChoice;

  useEffect(() => {
    const nextKey = selectedChoice?.key ?? '';
    if (selectedKey !== nextKey) setSelectedKey(nextKey);
  }, [selectedChoice?.key, selectedKey]);

  const selectedOriginId = selectedChoice?.scope === 'preview' ? selectedChoice.originId : null;
  const selectedPreviewElement = selectedOriginId ? previewElements.get(selectedOriginId) : undefined;
  const isPreviewMedia = selectedChoice?.scope === 'preview' && selectedChoice.source.kind === 'media';
  const isProgramMediaTarget = selectedChoice?.scope === 'program' && selectedChoice.source.kind === 'media';
  const selectedProgramElement = isProgramMediaTarget ? elements.get(selectedChoice.runtimeId) : undefined;
  const [programTime, setProgramTime] = useState({ currentTime: 0, duration: 0 });

  useEffect(() => {
    if (!selectedProgramElement) {
      setProgramTime({ currentTime: 0, duration: 0 });
      return;
    }
    const updateTime = () => setProgramTime({
      currentTime: Number.isFinite(selectedProgramElement.currentTime) ? selectedProgramElement.currentTime : 0,
      duration: selectedProgramElement.duration,
    });
    updateTime();
    selectedProgramElement.addEventListener('timeupdate', updateTime);
    selectedProgramElement.addEventListener('durationchange', updateTime);
    selectedProgramElement.addEventListener('loadedmetadata', updateTime);
    selectedProgramElement.addEventListener('seeking', updateTime);
    selectedProgramElement.addEventListener('seeked', updateTime);
    return () => {
      selectedProgramElement.removeEventListener('timeupdate', updateTime);
      selectedProgramElement.removeEventListener('durationchange', updateTime);
      selectedProgramElement.removeEventListener('loadedmetadata', updateTime);
      selectedProgramElement.removeEventListener('seeking', updateTime);
      selectedProgramElement.removeEventListener('seeked', updateTime);
    };
  }, [selectedChoice?.key, selectedProgramElement]);

  useEffect(() => {
    if (isPreviewMedia && selectedPreviewElement) selectedPreviewElement.muted = true;
  }, [isPreviewMedia, selectedOriginId, selectedPreviewElement]);

  if (!selectedChoice) return null;

  const kind = selectedChoice.source.kind;
  const isMedia = kind === 'media';
  const isPreview = selectedChoice.scope === 'preview';
  const isProgramMedia = isMedia && selectedChoice.scope === 'program';
  const mediaElement = isProgramMedia ? elements.get(selectedChoice.runtimeId) : undefined;
  const programPlayback = playbackStates[selectedChoice.runtimeId];
  const previewPlayback = selectedOriginId ? previewPlaybackStates[selectedOriginId] : undefined;
  const previewCurrentTime = previewPlayback?.currentTime ?? 0;
  const previewDuration = previewPlayback?.duration ?? 0;
  const previewReady = previewPlayback?.ready === true;
  const programReady = isProgramMedia && !programLocked && mediaElement !== undefined
    && resourceStatuses[selectedChoice.runtimeId]?.state === 'ready';
  const previewAvailable = Boolean(selectedOriginId && previewOriginSourceIds.has(selectedOriginId));
  const ended = (isProgramMedia ? programPlayback?.ended : previewPlayback?.ended) === true;
  const paused = (isProgramMedia ? programPlayback?.paused : previewPlayback?.paused) !== false || ended;
  const runProgramCommand = (command: MediaPlaybackCommand) => {
    if (!programReady || !mediaElement) return;
    void runMediaPlaybackCommand(mediaElement, command, onError);
  };
  const runPreviewCommand = (command: MediaPlaybackCommand) => {
    if (!selectedOriginId || !previewAvailable) return;
    if (command === 'toggle') {
      if (selectedPreviewElement) onTogglePreview(selectedOriginId);
      else onStartPreview(selectedOriginId);
    } else if (command === 'restart') onRestartPreview(selectedOriginId);
    else onStopPreview(selectedOriginId);
  };

  const controls = <Toolbar.Group label="Stage source controls" className="min-w-0 max-w-full" data-testid="stage-source-controls">
    <div data-testid="stage-source-selector" role="presentation" className="min-w-0" onKeyDown={stopToolbarRovingForIndependentControl}>
      <Field labelPlacement="hidden">
        <Field.Label>Stage source</Field.Label>
        <Select
          size="sm"
          className="w-52 max-w-[24vw]"
          value={selectedChoice.key}
          onValueChange={(key) => {
          setSelectedKey(key);
          const nextChoice = choices.find((choice) => choice.key === key);
          if (nextChoice && isSlideSource(nextChoice.source)) slides.onSelect(nextChoice.runtimeId);
        }}
        >
          {choices.map((choice) => (
            <Select.Option key={choice.key} value={choice.key} textValue={`${sourceName(choice)}, ${choice.kindLabel}, ${scopeLabel(choice.scope)}`}>
              <span className="flex min-w-0 w-full items-center gap-2">
                <span className="shrink-0 text-tertiary" aria-hidden="true">{sourceIcon(choice.source.kind, choice.source.mediaKind)}</span>
                <span className="min-w-0 flex-1 truncate">{sourceName(choice)}</span>
                <ScopeIndicator scope={choice.scope} />
              </span>
            </Select.Option>
          ))}
        </Select>
      </Field>
    </div>
    <Toolbar.Separator />
    <div data-testid="stage-source-transport" className="flex min-w-0 items-center gap-1">
      {/* Changing source or monitor drops keyboard focus instead of transferring playback to a fallback source. */}
      {isMedia && <Toolbar.Group key={selectedChoice.key} tabIndex={-1} data-shortcut-panel="stream-media"
        data-shortcut-id={selectedChoice.key} aria-keyshortcuts="Space"
        label={isPreview ? `Silent Preview ${getKindLabel(selectedChoice.source).toLowerCase()} playback` : 'Program media playback'}
        className="outline-none"
        onKeyDown={(event) => {
          if (event.key !== ' ' || event.defaultPrevented) return;
          if (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
            || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.getModifierState('AltGraph')
            || overlays?.stack.length) {
            event.preventDefault();
            return;
          }
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          if (event.currentTarget !== document.activeElement) return;
          if (isProgramMedia) runProgramCommand('toggle');
          else if (!selectedPreviewElement || previewReady) runPreviewCommand('toggle');
        }}
        title={`${sourceName(selectedChoice)} · ${scopeLabel(selectedChoice.scope)}`} data-testid="stage-media-transport">
        {isProgramMedia && <>
          <Toolbar.Button icon variant="ghost" size="md" label={ended ? 'Replay media' : paused ? 'Play media' : 'Pause media'}
            disabled={!programReady} onClick={() => runProgramCommand('toggle')}>
            {paused ? <Play /> : <Pause />}
          </Toolbar.Button>
          <Toolbar.Button icon variant="ghost" size="md" label="Restart media" disabled={!programReady}
            onClick={() => runProgramCommand('restart')}><ArrowCounterClockwise /></Toolbar.Button>
          <Toolbar.Button icon variant="ghost" size="md" label="Stop media" disabled={!programReady}
            onClick={() => runProgramCommand('stop')}><Square /></Toolbar.Button>
          <span className="shrink-0 text-body-sm tabular-nums text-secondary" role="timer" data-testid="stage-media-time"
            aria-label={`Program ${selectedChoice.source.mediaKind} ${formatMediaTime(programTime.currentTime)} of ${formatMediaTime(programTime.duration)}`}>
            {formatMediaTime(programTime.currentTime)} / {formatMediaTime(programTime.duration)}
          </span>
        </>}
        {isPreview && <>
          {!selectedPreviewElement
            ? <Toolbar.Button icon variant="ghost" size="md" label="Play Preview" title="Play Preview · silent"
              disabled={!previewAvailable} onClick={() => runPreviewCommand('toggle')}><Play /></Toolbar.Button>
            : <>
              <Toolbar.Button icon variant="ghost" size="md" label={ended ? 'Replay Preview' : paused ? 'Play Preview' : 'Pause Preview'}
                disabled={!previewReady} onClick={() => runPreviewCommand('toggle')}>
                {paused ? <Play /> : <Pause />}
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" size="md" label="Restart Preview" disabled={!previewReady}
                onClick={() => runPreviewCommand('restart')}><ArrowCounterClockwise /></Toolbar.Button>
              <Toolbar.Button icon variant="ghost" size="md" label="Stop Preview" disabled={!previewReady}
                onClick={() => runPreviewCommand('stop')}><Square /></Toolbar.Button>
            </>}
          {isPreviewMedia && <>
            <div role="presentation" className="w-24" onKeyDown={stopToolbarRovingForIndependentControl}>
              <Field labelPlacement="hidden" disabled={!previewReady || previewDuration <= 0}>
                <Field.Label>{`Preview ${selectedChoice.source.mediaKind} position`}</Field.Label>
                <Slider
                  size="sm"
                  className="w-full"
                  min={0}
                  max={previewDuration > 0 ? previewDuration : 100}
                  step={0.1}
                  value={Math.min(previewCurrentTime, previewDuration || 1)}
                  disabled={!previewReady || previewDuration <= 0}
                  onValueChange={(currentTime) => {
                  if (!selectedPreviewElement) return;
                  selectedPreviewElement.currentTime = currentTime;
                }}
                />
              </Field>
            </div>
            <span className="shrink-0 text-body-sm tabular-nums text-secondary" role="timer" data-testid="stage-media-time"
              aria-label={`Preview ${selectedChoice.source.mediaKind} ${formatMediaTime(previewCurrentTime)} of ${formatMediaTime(previewDuration)}`}>
              {formatMediaTime(previewCurrentTime)} / {formatMediaTime(previewDuration)}
            </span>
          </>}
        </>}
      </Toolbar.Group>}
      {kind === 'slideshow' || kind === 'presentation' ? <div data-testid="stage-slide-transport" className="flex items-center">
        <SlideControls disabled={programLocked} source={slides.sources.find((source) => getSourceRuntimeId(source) === selectedChoice.runtimeId) ?? null}
          onNavigate={(action) => {
            const source = slides.sources.find((candidate) => getSourceRuntimeId(candidate) === selectedChoice.runtimeId);
            if (source && !programLocked) navigateSlidePlayback(source, action);
          }} />
      </div> : null}
    </div>
  </Toolbar.Group>;
  if (!collapsed) return controls;
  return <Popover>
    <Popover.Trigger><Button.Icon variant="ghost" size="md" label="Media controls"><DotsThree /></Button.Icon></Popover.Trigger>
    <Popover.Content placement="top-end" className="p-2">{controls}</Popover.Content>
  </Popover>;
}
