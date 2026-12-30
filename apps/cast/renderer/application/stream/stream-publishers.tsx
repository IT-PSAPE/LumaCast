import { useEffect } from 'react';
import { useStreamFigures, useStreamShortcuts, useStreamStudio, useWorkbenchContext } from '@lumacast/stream-studio';
import { publishStreamFigures, publishStreamSummary } from '../../features/observability';
import { summarizeStreamActivity } from './stream-summary';

/** Publishes the studio's live figures to the status bar and clears them when the studio goes. */
export function StreamFiguresPublisher() {
  return useStreamStudio().ready ? <ReadyFiguresPublisher /> : null;
}

function ReadyFiguresPublisher() {
  const { bitrateKbps, droppedFrames, recordingDroppedFrames, replayDroppedFrames, fps, diskFreeBytes } = useStreamFigures();
  useEffect(() => {
    publishStreamFigures({ bitrateKbps, droppedFrames, recordingDroppedFrames, replayDroppedFrames, fps, diskFreeBytes });
  }, [bitrateKbps, droppedFrames, recordingDroppedFrames, replayDroppedFrames, fps, diskFreeBytes]);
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
  const trouble = streaming.troubledOutput;
  const summary = summarizeStreamActivity({
    streamStatus: trouble ?? streaming.streamStatus,
    named: Object.values(streaming.outputStatuses).filter(({ state }) => state === 'live' || state === 'connecting').length > 1,
    alsoLive: trouble && Object.values(streaming.outputStatuses).find((status) => status !== trouble && status.state === 'live'),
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
