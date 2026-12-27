import { useCallback, useMemo } from 'react';
import {
  ANY_STREAM, STREAM_OUTPUT_LABELS, STREAM_OUTPUTS, clockSettings, findNamed, triggerSceneName,
  type SavedStreamOutput, type TriggerBinding, type TriggerType,
} from '@lumacast/automation';
import type { Timer } from '@lumacast/composition';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useCueContext } from '../../features/automation';
import type { Choice } from './choice-field';
import { formatClockTime, triggerWord } from './step-text';
import { useSlideItems, type SlideItem } from './use-slide-items';

const byName = ({ id, name }: { id: string; name: string }): Choice => ({ value: id, label: name });

const OUTPUTS: readonly Choice[] = [
  { value: ANY_STREAM, label: 'Any stream' },
  ...STREAM_OUTPUTS.map((output) => ({ value: output, label: STREAM_OUTPUT_LABELS[output] })),
];
const PAGES: readonly Choice[] = [{ value: 'show', label: 'Show' }, { value: 'stream', label: 'Stream' }];

/** Whether this timer can ever do what the trigger waits for. */
function canTrigger(timer: Timer, triggerType: TriggerType): boolean {
  if (triggerType === 'timer.started') return timer.kind !== 'countdown-to-time';
  if (triggerType === 'timer.ended') return timer.kind !== 'elapsed' || timer.elapsedEndSeconds !== null;
  return true;
}

interface TriggerSources {
  items: SlideItem[];
  /** What a trigger of this type can watch. Slides are picked from `items`. */
  sourceChoices: (triggerType: TriggerType) => readonly Choice[];
  /** Where a trigger comes from: "Built to Last · Slide 1", "Sermon", "1:00 PM". */
  describeSource: (binding: TriggerBinding) => string;
  /** The same on a card, which has no room for more: "1:00 PM · Every day". */
  describeOnCard: (binding: TriggerBinding) => string;
}

export function useTriggerSources(): TriggerSources {
  const { overlays, timers, mediaAssets } = useProjectContent();
  const { scenes, slideName } = useCueContext();
  const items = useSlideItems();

  const sourceChoices = useCallback((triggerType: TriggerType): readonly Choice[] => {
    switch (triggerType) {
      case 'item.live':
      case 'item.exit': return items.map(byName);
      case 'overlay.shown':
      case 'overlay.hidden': return overlays.map(byName);
      case 'media.started':
      case 'media.ended': return mediaAssets.filter(({ type }) => type === 'video' || type === 'audio').map(byName);
      case 'timer.started':
      case 'timer.reached':
      case 'timer.ended': return timers.filter((timer) => canTrigger(timer, triggerType)).map(byName);
      case 'scene.live': return (scenes ?? []).map(byName);
      case 'output.started':
      case 'output.stopped':
      case 'output.failed': return OUTPUTS;
      case 'page.opened': return PAGES;
      default: return [];
    }
  }, [items, mediaAssets, overlays, scenes, timers]);

  const describeSource = useCallback((binding: TriggerBinding): string => {
    const { triggerType, sourceId, config } = binding;
    const named = (list: readonly { id: string; name: string }[]) => list.find(({ id }) => id === sourceId)?.name;
    switch (triggerType) {
      case 'app.startup': return 'App';
      case 'clock.time': return formatClockTime(clockSettings(config)?.time ?? '00:00');
      case 'slide.activate':
      case 'slide.take':
      case 'slide.exit': return (sourceId && slideName(sourceId)) || 'Missing slide';
      case 'item.live':
      case 'item.exit': return named(items) ?? 'Missing item';
      case 'overlay.shown':
      case 'overlay.hidden': return named(overlays) ?? 'Missing overlay';
      case 'media.started':
      case 'media.ended': return named(mediaAssets) ?? 'Missing media';
      case 'timer.started':
      case 'timer.reached':
      case 'timer.ended': return named(timers) ?? 'Missing timer';
      case 'scene.live': {
        const name = triggerSceneName(config);
        return (scenes ? findNamed(scenes, sourceId, name)?.name : name) ?? 'Missing scene';
      }
      case 'output.started':
      case 'output.stopped':
      case 'output.failed': return sourceId === ANY_STREAM ? 'Any stream' : STREAM_OUTPUT_LABELS[sourceId as SavedStreamOutput] ?? 'App';
      default: return sourceChoices(triggerType).find(({ value }) => value === sourceId)?.label ?? 'App';
    }
  }, [items, mediaAssets, overlays, scenes, slideName, sourceChoices, timers]);

  const describeOnCard = useCallback((binding: TriggerBinding): string => {
    const source = describeSource(binding);
    return binding.triggerType === 'clock.time' || binding.triggerType === 'timer.reached' ? `${source} · ${triggerWord(binding)}` : source;
  }, [describeSource]);

  return useMemo(() => ({ items, sourceChoices, describeSource, describeOnCard }), [describeOnCard, describeSource, items, sourceChoices]);
}
