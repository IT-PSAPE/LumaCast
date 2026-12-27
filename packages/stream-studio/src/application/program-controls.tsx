import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FilmSlate } from '@phosphor-icons/react';
import { ColorField, Field, NumberField, Select, Separator, Toolbar } from '@lumacast/ui';
import { stopToolbarRovingForIndependentControl } from '../shared/toolbar-keyboard';
import { MediaControls } from '../source/media-controls';
import { primaryShortcutLabel, type StreamSource } from '@lumacast/stream-model';
import { getOriginSourceId, getSourceRuntimeId, type RuntimeSource } from '../source/source-runtime';
import type { SourceStatus } from '../source/source-availability';
import type { SceneTransitionType } from '../canvas/scene-transition';
import { useWorkbenchContext } from './workbench-context';

export const transitionOptions: { value: SceneTransitionType; label: string }[] = [
  { value: 'Fade', label: 'Fade' },
  { value: 'Cut', label: 'Cut' },
  { value: 'Swipe', label: 'Swipe' },
  { value: 'Slide', label: 'Slide' },
  { value: 'FadeToColor', label: 'Fade to Color' },
];

export interface ProgramControlsProps {
  studioMode: boolean;
  /** Show the transition and its duration. Default true. */
  showTransition?: boolean;
  transition: {
    type: SceneTransitionType;
    setType: (type: SceneTransitionType) => void;
    color: string;
    setColor: (color: string) => void;
    ms: number;
    setMs: (ms: number) => void;
    canTransition: boolean;
    onTransition: () => void;
  };
  media: {
    sources: RuntimeSource[];
    programSourceIds: ReadonlySet<string>;
    previewSourceIds: ReadonlySet<string>;
    elements: Map<string, HTMLMediaElement>;
    playbackStates: Record<string, { paused: boolean; ended: boolean }>;
    resourceStatuses: Record<string, SourceStatus>;
    onError: (message: string) => void;
  };
  slides: {
    sources: StreamSource[];
    selected: StreamSource | null;
    onSelect: (runtimeId: string) => void;
  };
}

/** Below these widths the media controls no longer fit beside the rest of the bar and move into its menu. */
const NARROW = 400;
const NARROW_WITH_TRANSITION = 640;

/** Transition controls on the left and the selected source transport on the right. */
export function ProgramControls({ studioMode, showTransition = true, transition, media, slides }: ProgramControlsProps) {
  const { platform, runtime, actions, lockedReason, lockNotice } = useWorkbenchContext();
  const locked = Boolean(lockedReason);
  const barRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const measure = () => setNarrow(bar.clientWidth > 0 && bar.clientWidth < (showTransition ? NARROW_WITH_TRANSITION : NARROW));
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    measure();
    return () => observer.disconnect();
  }, [showTransition]);
  const previewSources = useMemo(() => runtime.visibleEditorSources.filter((source) => {
    const runtimeId = getSourceRuntimeId(source);
    return media.previewSourceIds.has(runtimeId) && runtime.previewOriginSourceIds.has(getOriginSourceId(source));
  }), [runtime.visibleEditorSources, runtime.previewOriginSourceIds, media.previewSourceIds]);

  return (
    <>
    <Separator />
    {locked && lockNotice}
    <div ref={barRef} className="min-w-0">
    <Toolbar size="sm" label="Program controls" data-testid="stage-toolbar" className="min-w-0">
      {showTransition && <Toolbar.Group label="Transition" data-transition-controls="" className="shrink-0">
        <div role="presentation" onKeyDown={stopToolbarRovingForIndependentControl}>
          <Field labelPlacement="hidden">
            <Field.Label>Scene transition</Field.Label>
            <Select<SceneTransitionType>
              size="sm"
              className="w-28"
              disabled={locked}
              value={transition.type}
              onValueChange={transition.setType}
            >
              {transitionOptions.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </Field>
        </div>
        {transition.type === 'FadeToColor' && (
          <div role="presentation" onKeyDown={stopToolbarRovingForIndependentControl}>
            <Field labelPlacement="hidden">
              <Field.Label>Transition color</Field.Label>
              <ColorField
                size="sm"
                className="w-28"
                disabled={locked}
                allowAlpha={false}
                value={transition.color}
                onValueChange={transition.setColor}
              />
            </Field>
          </div>
        )}
        <Field labelPlacement="hidden">
          <Field.Label>Transition duration in milliseconds</Field.Label>
          <NumberField
            size="sm"
            className="w-24"
            disabled={locked}
            commitOn="change"
            min={50}
            max={5000}
            step={50}
            value={transition.ms}
            onValueChange={transition.setMs}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">ms</span>
          </NumberField>
        </Field>
        {studioMode && (
          <Toolbar.Button data-testid="stage-take" variant="primary" size="md" aria-label="Transition scene"
            title={`Transition scene (${primaryShortcutLabel(platform, 'Enter')})`} aria-keyshortcuts={platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter'}
            disabled={locked || !transition.canTransition} onClick={() => transition.onTransition()}>
            Transition <FilmSlate className="size-icon-md" />
          </Toolbar.Button>
        )}
      </Toolbar.Group>}
      <Toolbar.Spacer />
      <MediaControls
        collapsed={narrow}
        sources={media.sources}
        programSourceIds={media.programSourceIds}
        previewSourceIds={media.previewSourceIds}
        previewSources={previewSources}
        previewOriginSourceIds={runtime.previewOriginSourceIds}
        elements={media.elements}
        playbackStates={media.playbackStates}
        previewElements={runtime.editorPreviewMediaElements}
        previewPlaybackStates={runtime.editorPreviewMediaPlaybackStates}
        onStartPreview={actions.startPreviewPlayback}
        onTogglePreview={actions.togglePreviewPlayback}
        onRestartPreview={actions.restartPreviewPlayback}
        onStopPreview={actions.stopPreviewPlayback}
        onControlOnlineVideo={actions.controlOnlineVideo}
        resourceStatuses={media.resourceStatuses}
        onError={media.onError}
        programLocked={locked}
        slides={slides}
      />
    </Toolbar>
    </div>
    <Separator />
    </>
  );
}
