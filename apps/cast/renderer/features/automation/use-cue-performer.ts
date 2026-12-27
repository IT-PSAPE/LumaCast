import { useCallback, useEffect, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import { IDLE_TIMER_RUN_STATE, getSlideItemRef, resolveTimerReading } from '@lumacast/composition';
import {
  STREAM_OUTPUT_LABELS, findNamed, findSource, isSourceTarget, isStreamOutput,
  type AutomationCuePerformer, type CuePayload, type SavedStreamOutput, type StreamOutput, type StreamSceneTarget, type StreamSourceTarget,
} from '@lumacast/automation';
import { performLiveIntent, readLiveState } from '@renderer/contexts/session/live-ports';
import { useSlides } from '@renderer/contexts/slide-context';
import { readStreamScenes, runStreamCommand, useStreamControl } from '@renderer/contexts/stream-control';
import { useProjectContent } from '@renderer/contexts/use-project-content';

type TimerCommand = 'timer.start' | 'timer.pause' | 'timer.reset';

const SERVICES: readonly StreamOutput[] = ['youtube', 'zoom'];

function sceneOf(payload: CuePayload): Id {
  const { sceneId, name } = payload as Partial<StreamSceneTarget>;
  const scene = findNamed(readStreamScenes() ?? [], sceneId ?? null, name ?? null);
  if (!scene) throw new Error(name ? `Stream has no scene named ${name}` : 'No scene was chosen');
  return scene.id;
}

function sourceOf(payload: CuePayload): { sceneId: Id; sourceId: Id } {
  const target = payload as Partial<StreamSourceTarget>;
  if (!isSourceTarget(target)) throw new Error('No source was chosen');
  const found = findSource(readStreamScenes() ?? [], target);
  if (!found) throw new Error(`Stream has no source named ${target.name} in ${target.sceneName}`);
  return { sceneId: found.scene.id, sourceId: found.source.id };
}

/** Carries out the cues that reach slides, timers and Stream. Each one sees what the one before it did. */
export function useCuePerformer(): AutomationCuePerformer {
  const slides = useSlides();
  const content = useProjectContent();
  const latest = useRef({ slides, content });
  latest.current = { slides, content };

  // A cue is often set off by the very click that changes what it has to look at. This waits until that is on screen.
  const waiting = useRef<Array<{ pass: number; resolve: () => void }>>([]);
  const lastPass = useRef(0);
  const [pass, setPass] = useState(0);
  useEffect(() => {
    const done = waiting.current.filter((entry) => entry.pass <= pass);
    waiting.current = waiting.current.filter((entry) => entry.pass > pass);
    for (const { resolve } of done) resolve();
  }, [pass]);
  const settle = useCallback(() => new Promise<void>((resolve) => {
    lastPass.current += 1;
    waiting.current.push({ pass: lastPass.current, resolve });
    setPass(lastPass.current);
  }), []);

  return useCallback<AutomationCuePerformer>(async ({ kind, payload }) => {
    function stepSlide(by: 1 | -1) {
      const live = readLiveState(0)?.slide;
      if (!live?.slideId) throw new Error('No slide is live');
      const itemSlides = latest.current.content.slidesForItemRef(live.itemRef);
      const next = itemSlides[itemSlides.findIndex(({ id }) => id === live.slideId) + by];
      // The first and last slide stay where they are, as they do for the arrow keys.
      if (next) latest.current.slides.activateScheduledSlide(live.itemRef, next.id);
    }

    function showSlide() {
      const slide = latest.current.content.liveSlidesById.get((payload as { slideId?: Id }).slideId ?? '');
      const itemRef = slide && getSlideItemRef(slide);
      if (!itemRef) throw new Error('That slide is no longer in the project');
      latest.current.slides.activateScheduledSlide(itemRef, slide.id);
    }

    function moveTimer(command: TimerCommand) {
      const timer = latest.current.content.timersById.get((payload as { timerId?: Id }).timerId ?? '');
      if (!timer) throw new Error('That timer is no longer in the project');
      const { phase } = resolveTimerReading(timer, readLiveState(0)?.timers[timer.id] ?? IDLE_TIMER_RUN_STATE, Date.now());
      // One that has run out would otherwise stay there.
      const steps: TimerCommand[] = command === 'timer.start' && (phase === 'finished' || phase === 'overrun') ? ['timer.reset', command] : [command];
      for (const type of steps) {
        const result = performLiveIntent({ type, timerId: timer.id });
        if (!result.ok) throw new Error(result.reason);
      }
    }

    switch (kind) {
      case 'slide.next':
      case 'slide.previous':
      case 'slide.show':
      case 'timer.start':
      case 'timer.pause':
      case 'timer.reset':
        await settle();
        if (kind === 'slide.next') stepSlide(1);
        else if (kind === 'slide.previous') stepSlide(-1);
        else if (kind === 'slide.show') showSlide();
        else moveTimer(kind);
        return settle();
      case 'scene.show':
        return runStreamCommand(() => ({ type: 'transition', sceneId: sceneOf(payload) }));
      case 'source.show':
      case 'source.hide':
        return runStreamCommand(() => ({ type: 'setSourceVisible', ...sourceOf(payload), visible: kind === 'source.show' }));
      case 'source.mute':
      case 'source.unmute':
        return runStreamCommand(() => ({ type: 'setMixer', sourceId: sourceOf(payload).sourceId, muted: kind === 'source.mute' }));
      case 'output.start':
      case 'output.stop': {
        const { output } = payload as { output?: SavedStreamOutput };
        if (!output) throw new Error('No output was chosen');
        if (!isStreamOutput(output)) throw new Error(`Stream no longer has ${STREAM_OUTPUT_LABELS[output]} as a channel`);
        if (kind === 'output.start') {
          return runStreamCommand(() => ({ type: 'startChannel', channelId: output }), { needsDestinations: SERVICES.includes(output) });
        }
        // Nothing is running, so there is no reason to load Stream just to stop it.
        if (!useStreamControl.getState().live) return undefined;
        return runStreamCommand(() => ({ type: 'stopChannel', channelId: output }));
      }
      case 'replay.save':
        if (!useStreamControl.getState().live) throw new Error('Start the replay buffer first');
        return runStreamCommand(() => ({ type: 'saveReplay' }));
      default:
        throw new Error('This cue cannot run here');
    }
  }, [settle]);
}
