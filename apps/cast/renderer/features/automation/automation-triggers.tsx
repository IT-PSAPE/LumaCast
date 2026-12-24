import { useEffect, useRef } from 'react';
import {
  TRIGGER_PAGES, clockTriggers, outputTriggers, sceneTriggers, seeOutputs, seeTimers, timerTriggers, watchMinutes,
  type AutomationTriggerEventDetail, type SeenOutputs, type SeenTimers, type TriggerPage,
} from '@lumacast/automation';
import { usePresentationOverlayLayer } from '@renderer/contexts/playback/playback-context';
import { readStreamScenes, useStreamControl } from '@renderer/contexts/stream-control';
import { useTimers } from '@renderer/contexts/timers/timers-context';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useWorkbench } from '@renderer/contexts/workbench-context';
import { useLatest } from '@renderer/hooks/use-latest';
import { dispatchAutomationTriggerEvent } from '@renderer/utils/automation-events';
import { AUTOMATION_REAL_CLOCK } from './automation-clock';

function fire(triggers: readonly AutomationTriggerEventDetail[]): void {
  for (const trigger of triggers) dispatchAutomationTriggerEvent(trigger);
}

const isTriggerPage = (page: string): page is TriggerPage => (TRIGGER_PAGES as readonly string[]).includes(page);

/**
 * Watches everything a trigger can wait for that does not announce itself: the clock, timers, overlays, Stream and the
 * page on screen. Slides and media announce their own. A machine that follows a host keeps watching, so that taking
 * over fires nothing old, but `AutomationProvider` ignores what it says.
 */
export function AutomationTriggers() {
  const { triggerBindings } = useProjectContent();
  const { timers, runStates, readings } = useTimers();
  const { activeOverlayIds } = usePresentationOverlayLayer();
  const { state: { workbenchMode } } = useWorkbench();
  const live = useStreamControl((state) => state.live);
  const bindings = useLatest(triggerBindings);

  const watchesClock = triggerBindings.some(({ triggerType, enabled }) => triggerType === 'clock.time' && enabled);
  useEffect(() => (
    watchesClock ? watchMinutes(AUTOMATION_REAL_CLOCK, (minute) => fire(clockTriggers(bindings.current, minute))) : undefined
  ), [bindings, watchesClock]);

  // `readings` is what moves, once a second, while a timer runs.
  const seenTimers = useRef<SeenTimers | null>(null);
  useEffect(() => {
    const before = seenTimers.current;
    const now = seeTimers(timers, runStates, Date.now());
    seenTimers.current = now;
    if (before) fire(timerTriggers(bindings.current, before, now));
  }, [bindings, readings, runStates, timers]);

  const seenOverlays = useRef(activeOverlayIds);
  useEffect(() => {
    const before = seenOverlays.current;
    seenOverlays.current = activeOverlayIds;
    fire(activeOverlayIds.filter((id) => !before.includes(id)).map((sourceId) => ({ triggerType: 'overlay.shown', sourceId })));
    fire(before.filter((id) => !activeOverlayIds.includes(id)).map((sourceId) => ({ triggerType: 'overlay.hidden', sourceId })));
  }, [activeOverlayIds]);

  const seenStream = useRef<{ collectionId: string; programSceneId: string; outputs: SeenOutputs } | null>(null);
  useEffect(() => {
    const before = seenStream.current;
    if (!live) {
      seenStream.current = null;
      return;
    }
    const outputs = seeOutputs(before?.outputs ?? null, live.channels);
    seenStream.current = { collectionId: live.collectionId, programSceneId: live.programSceneId, outputs };
    if (!before) return;
    fire(outputTriggers(before.outputs, outputs));
    if (before.collectionId === live.collectionId && before.programSceneId !== live.programSceneId) {
      fire(sceneTriggers(bindings.current, readStreamScenes() ?? [], live.programSceneId));
    }
  }, [bindings, live]);

  // The page LumaCast opens on was not opened by anybody.
  const seenPage = useRef(workbenchMode);
  useEffect(() => {
    if (seenPage.current === workbenchMode) return;
    seenPage.current = workbenchMode;
    if (isTriggerPage(workbenchMode)) fire([{ triggerType: 'page.opened', sourceId: workbenchMode }]);
  }, [workbenchMode]);

  return null;
}
