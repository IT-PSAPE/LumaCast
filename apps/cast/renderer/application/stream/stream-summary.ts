import type { StreamRuntimeStatus } from '@lumacast/stream-model';
import type { StreamSummary } from '../../features/observability';

export interface StreamActivity {
  streamStatus: StreamRuntimeStatus;
  /** An output is stalled or backing up. */
  streamUnhealthy: boolean;
  recording: { startedAt: number | null; pausedAt: number | null; finalizing: boolean };
  replayBufferStartedAt: number | null;
}

type Tone = StreamSummary['tone'];
const SEVERITY: Record<Tone, number> = { success: 0, warning: 1, error: 2 };

/**
 * What the status bar says about Stream: running or failed outputs only, `null` when nothing is. Worst tone wins, so a
 * healthy recording never hides a failing stream.
 */
export function summarizeStreamActivity({ streamStatus, streamUnhealthy, recording, replayBufferStartedAt }: StreamActivity): StreamSummary | null {
  const parts: Array<{ text: string; tone: Tone }> = [];

  if (streamStatus.state === 'error') {
    parts.push({ text: 'Stream failed', tone: 'error' });
  } else if (streamStatus.state === 'connecting') {
    parts.push({ text: streamStatus.reconnectAttempt !== undefined ? 'Reconnecting' : 'Connecting', tone: 'warning' });
  } else if (streamStatus.state === 'live') {
    // The encoder totals include earlier incidents. They do not tell us whether delivery has recovered.
    const hasFrameHistory = Boolean(streamStatus.droppedFrames || streamStatus.repeatedFrames);
    parts.push(streamUnhealthy
      ? { text: 'Live · stream unstable', tone: 'warning' }
      : { text: hasFrameHistory ? 'Live' : 'Live · stream healthy', tone: 'success' });
  }

  if (recording.finalizing) parts.push({ text: 'Saving recording', tone: 'warning' });
  else if (recording.startedAt !== null) parts.push(recording.pausedAt === null ? { text: 'Recording', tone: 'success' } : { text: 'Recording paused', tone: 'warning' });

  if (replayBufferStartedAt !== null) parts.push({ text: 'Replay buffer on', tone: 'success' });

  if (parts.length === 0) return null;
  return {
    text: parts.map((part) => part.text).join(' · '),
    tone: parts.reduce<Tone>((worst, part) => (SEVERITY[part.tone] > SEVERITY[worst] ? part.tone : worst), 'success'),
  };
}
