import { useEffect } from 'react';
import { useStreamFigures, useStreamShortcuts, useStreamStudio, useWorkbenchContext } from '@lumacast/stream-studio';
import { publishStreamFigures, publishStreamSummary } from '../../features/observability';
import { summarizeStreamActivity } from './stream-summary';

/** Publishes the studio's live figures to the status bar and clears them when the studio goes. */
export function StreamFiguresPublisher() {
  return useStreamStudio().ready ? <ReadyFiguresPublisher /> : null;
}

function ReadyFiguresPublisher() {
  const { features: { streaming, ndi } } = useWorkbenchContext();
  const ndiMissedFrames = ndi.sending ? ndi.missedFrames : undefined;
  const repeatedFrames = Object.values(streaming.outputStatuses).reduce((worst, status) =>
    status.state === 'live' ? Math.max(worst, status.repeatedFrames ?? 0) : worst, 0);
  const { bitrateKbps, droppedFrames, droppedPercent, captureMissedFrames, fps, diskFreeBytes } = useStreamFigures();
  useEffect(() => {
    publishStreamFigures({ bitrateKbps, droppedFrames, droppedPercent, captureMissedFrames, fps, diskFreeBytes, ndiMissedFrames, repeatedFrames });
  }, [bitrateKbps, droppedFrames, droppedPercent, captureMissedFrames, fps, diskFreeBytes, ndiMissedFrames, repeatedFrames]);
  useEffect(() => () => publishStreamFigures(null), []);
  return null;
}

/** Publishes Stream's live, recording or failed summary for the start of the status bar. */
export function StreamSummaryPublisher() {
  const { ready } = useStreamStudio();
  return ready ? <ReadySummaryPublisher /> : null;
}

function ReadySummaryPublisher() {
  const { features } = useWorkbenchContext();
  const { streaming, recording, replayBuffer } = features;
  const summary = summarizeStreamActivity({
    streamStatus: streaming.streamStatus,
    streamUnhealthy: Object.values(streaming.streamHealth).some((snapshot) => snapshot.stalled || snapshot.backpressure),
    recording: { startedAt: recording.recordingStartedAt, pausedAt: recording.recordingPausedAt, finalizing: recording.recordingFinalizing },
    replayBufferStartedAt: replayBuffer.replayBufferStartedAt,
  });
  const text = summary?.text;
  const tone = summary?.tone;
  useEffect(() => {
    publishStreamSummary(text !== undefined && tone !== undefined ? { text, tone } : null);
  }, [text, tone]);
  useEffect(() => () => publishStreamSummary(null), []);
  return null;
}

/** Window shortcuts of the studio: on in Stream mode while no overlay is open. The scene editor is one, but has a canvas of its own. */
export function StreamShortcutGate(props: { active: boolean; overlays: number }) {
  return useStreamStudio().ready ? <ReadyShortcutGate {...props} /> : null;
}

function ReadyShortcutGate({ active, overlays }: { active: boolean; overlays: number }) {
  const editing = useWorkbenchContext().features.workspace.sceneEdit !== null;
  useStreamShortcuts({ enabled: active && overlays <= (editing ? 1 : 0) });
  return null;
}
