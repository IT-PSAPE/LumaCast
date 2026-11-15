import { Clapperboard } from 'lucide-react';
import { ColorField, NumberField, Select, Toolbar } from '@lumacast/ui';
import { stopToolbarRovingForIndependentControl } from '../shared/toolbar-keyboard';
import { MediaControls } from '../source/media-controls';
import { SlideControls } from '../source/slide-controls';
import { navigateSlidePlayback } from '../source/slideshow';
import type { StreamSource } from '../../shared/desktop-api';
import { getSourceRuntimeId, type RuntimeSource } from '../source/source-runtime';
import type { SourceStatus } from '../source/source-availability';
import type { SceneTransitionType } from '../canvas/scene-transition';

export const transitionOptions: { value: SceneTransitionType; label: string }[] = [
  { value: 'Fade', label: 'Fade' },
  { value: 'Cut', label: 'Cut' },
  { value: 'Swipe', label: 'Swipe' },
  { value: 'Slide', label: 'Slide' },
  { value: 'FadeToColor', label: 'Fade to Color' },
];

export interface ProgramControlsProps {
  studioMode: boolean;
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

/** Transition, media and slide controls under the Program monitor. */
export function ProgramControls({ studioMode, transition, media, slides }: ProgramControlsProps) {
  return (
          <Toolbar size="sm" label="Program controls" className="border-t border-primary text-sm text-tertiary">
            <Toolbar.Group label="Transition">
              <div role="presentation" onKeyDown={stopToolbarRovingForIndependentControl}>
                <Select<SceneTransitionType> size="sm" className="w-28" label="Scene transition" labelPlacement="hidden" value={transition.type} onValueChange={transition.setType} options={transitionOptions} />
              </div>
              {transition.type === 'FadeToColor' && (
                <div role="presentation" onKeyDown={stopToolbarRovingForIndependentControl}>
                  <ColorField size="sm" className="w-28" label="Transition color" labelPlacement="hidden" allowAlpha={false} value={transition.color} onValueChange={transition.setColor} />
                </div>
              )}
              <NumberField size="sm" className="w-24" label="Transition duration in milliseconds" labelPlacement="hidden" suffix="ms" commitOn="change" min={50} max={5000} step={50} value={transition.ms} onValueChange={transition.setMs} />
              {studioMode && <Toolbar.Button variant="success" size="sm" aria-label="Transition scene" title="Transition scene" disabled={!transition.canTransition} onClick={() => transition.onTransition()}>Transition <Clapperboard size={13} /></Toolbar.Button>}
            </Toolbar.Group>
            <MediaControls sources={media.sources} programSourceIds={media.programSourceIds} previewSourceIds={media.previewSourceIds}
              elements={media.elements} playbackStates={media.playbackStates} resourceStatuses={media.resourceStatuses} onError={media.onError} />
            <Toolbar.Spacer />
            {slides.sources.length > 0 && <Toolbar.Group label="Slide source">
              <div role="presentation" onKeyDown={stopToolbarRovingForIndependentControl}>
                <Select size="sm" className="w-40" label="Slide source" labelPlacement="hidden" placeholder="Choose slides" value={slides.selected ? getSourceRuntimeId(slides.selected) : ''} onValueChange={slides.onSelect}
                  options={slides.sources.map((source) => ({ value: getSourceRuntimeId(source), label: source.name }))} />
              </div>
            </Toolbar.Group>}
            <SlideControls source={slides.selected} onNavigate={(action) => {
              if (slides.selected) navigateSlidePlayback(slides.selected, action);
            }} />
          </Toolbar>
  );
}
