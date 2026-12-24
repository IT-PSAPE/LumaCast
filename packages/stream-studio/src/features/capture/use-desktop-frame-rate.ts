import { useEffect, useRef } from 'react';
import { friendlyError } from '../../shared/friendly-error';
import { createDesktopFrameRateController, desktopFrameRateForSource } from './desktop-frame-rate';
import type { CaptureCore } from './capture-core';
import type { UseCaptureParams } from './use-capture';

/** Adjusts live desktop tracks without reacquiring capture or changing the on-air rate on Preview edits. */
export function useDesktopFrameRate(core: Pick<CaptureCore, 'runtimes' | 'runtimeRevision'>, params: UseCaptureParams) {
  const { runtimes, runtimeRevision } = core;
  const { allSources, programSourceIds, retainedSourceIds, outgoingSourceIds, outgoingFrameRate, displayFrameRate, programProject, project, setActionError } = params;
  const controller = useRef<ReturnType<typeof createDesktopFrameRateController> | null>(null);
  if (!controller.current) controller.current = createDesktopFrameRateController();
  const programFrameRate = programProject?.output.frameRate;
  const draftFrameRate = project?.output.frameRate;

  useEffect(() => {
    const seen = new Set<string>();
    for (const source of allSources) {
      if ((source.kind !== 'display' && source.kind !== 'window') || seen.has(source.id)) continue;
      seen.add(source.id);
      const stream = runtimes.current.get(source.id);
      if (!stream) continue;
      const rate = desktopFrameRateForSource(source.id, { programSourceIds, retainedSourceIds, outgoingSourceIds, programFrameRate, outgoingFrameRate, displayFrameRate, draftFrameRate });
      // An outgoing transition keeps its existing capture until it is released.
      const preserve = retainedSourceIds?.has(source.id) === true && !programSourceIds.has(source.id) && !outgoingSourceIds?.has(source.id);
      for (const track of stream.getVideoTracks()) {
        void controller.current!(track, rate, source.cursorMode ?? 'motion',
          () => runtimes.current.get(source.id) === stream,
          (error) => setActionError(`Desktop capture frame rate could not be changed. Capture remains active: ${friendlyError(error)}`),
          preserve);
      }
    }
  }, [allSources, displayFrameRate, draftFrameRate, outgoingFrameRate, outgoingSourceIds, programFrameRate, programSourceIds, retainedSourceIds, runtimeRevision, runtimes, setActionError]);
}
