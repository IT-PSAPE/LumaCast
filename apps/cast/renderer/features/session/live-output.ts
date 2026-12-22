import { readLiveState } from '../../contexts/session/live-ports';

/** Whether this machine has anything live to lose: on the output, playing, timed or running. */
export function hasLiveOutput(): boolean {
  const live = readLiveState(0);
  if (!live) return false;
  return Boolean(
    (live.contentVisible && live.slide?.slideId) || live.mediaAssetId || live.overlays.length > 0 || live.stageId
    || live.audio.assetId || live.video.assetId
    || Object.values(live.timers).some((timer) => timer.status !== 'idle')
    || live.automationRuns.some((run) => run.endedAt === null),
  );
}
