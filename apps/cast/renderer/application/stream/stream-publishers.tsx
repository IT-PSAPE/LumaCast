import { useEffect } from 'react';
import { useStreamFigures, useStreamShortcuts, useStreamStudio, useWorkbenchContext } from '@lumacast/stream-studio';
import { publishStreamFigures, publishStreamSummary } from '../../features/observability';
import { summarizeStreamActivity } from './stream-summary';

/** Publishes the studio's live figures to the status bar and clears them when the studio goes. */
export function StreamFiguresPublisher() {
  const { bitrateKbps, droppedFrames, droppedPercent, diskFreeBytes } = useStreamFigures();
  useEffect(() => {
    publishStreamFigures({ bitrateKbps, droppedFrames, droppedPercent, diskFreeBytes });
  }, [bitrateKbps, droppedFrames, droppedPercent, diskFreeBytes]);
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

/** Window shortcuts of the studio: on only while `active`. The caller decides what active means (Stream mode, no overlay). */
export function StreamShortcutGate({ active }: { active: boolean }) {
  useStreamShortcuts({ enabled: active });
  return null;
}
