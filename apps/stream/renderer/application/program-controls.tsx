import { Clapperboard } from 'lucide-react';
import { NumberField, ReacstButton, Select, Toolbar } from '@lumacast/ui';
import { MediaControls } from '../media-controls';
import { SlideControls } from '../slide-controls';
import { navigateSlidePlayback } from '../slideshow';
import type { StreamSource } from '../../shared/desktop-api';
import { getSourceRuntimeId, type RuntimeSource } from '../source-runtime';
import type { SourceStatus } from '../source-availability';
import type { SceneTransitionType } from '../scene-transition';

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
              <Select<SceneTransitionType> size="sm" className="w-28" label="Scene transition" labelPlacement="hidden" value={transition.type} onValueChange={transition.setType} options={transitionOptions} />
              {transition.type === 'FadeToColor' && (
                <label className="flex items-center gap-1.5 rounded-control bg-tertiary px-2 py-1">
                  <span>Color</span>
                  <input aria-label="Transition color" type="color" className="h-[18px] w-[19px] cursor-pointer rounded-hairline border border-primary bg-transparent p-px [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-hairline [&::-webkit-color-swatch]:border-0" value={transition.color} onChange={(event) => transition.setColor(event.target.value)} />
                </label>
              )}
              <NumberField size="sm" className="w-24" label="Transition duration in milliseconds" labelPlacement="hidden" suffix="ms" commitOn="change" min={50} max={5000} step={50} value={transition.ms} onValueChange={transition.setMs} />
              {studioMode && <ReacstButton variant="success" size="sm" aria-label="Transition scene" title="Transition scene" disabled={!transition.canTransition} onClick={() => transition.onTransition()}>Transition <Clapperboard size={13} /></ReacstButton>}
            </Toolbar.Group>
            <MediaControls sources={media.sources} programSourceIds={media.programSourceIds} previewSourceIds={media.previewSourceIds}
              elements={media.elements} playbackStates={media.playbackStates} resourceStatuses={media.resourceStatuses} onError={media.onError} />
            <Toolbar.Spacer />
            {slides.sources.length > 0 && <Toolbar.Group label="Slide source">
              <Select size="sm" className="w-40" label="Slide source" labelPlacement="hidden" placeholder="Choose slides" value={slides.selected ? getSourceRuntimeId(slides.selected) : ''} onValueChange={slides.onSelect}
                options={slides.sources.map((source) => ({ value: getSourceRuntimeId(source), label: source.name }))} />
            </Toolbar.Group>}
            <SlideControls source={slides.selected} onNavigate={(action) => {
              if (slides.selected) navigateSlidePlayback(slides.selected, action);
            }} />
          </Toolbar>
  );
}
