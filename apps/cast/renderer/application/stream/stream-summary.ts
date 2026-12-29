import type { StreamRuntimeStatus } from '@lumacast/stream-model';
import type { StreamSummary } from '../../features/observability';

export interface StreamActivity {
  streamStatus: StreamRuntimeStatus;
  /** Another output runs as well, so trouble needs the name of the one that has it. */
  named?: boolean;
  /** The other one, when it is live. */
  alsoLive?: StreamRuntimeStatus;
  /** An output is stalled or backing up. */
  streamUnhealthy: boolean;
  recording: { startedAt: number | null; pausedAt: number | null; finalizing: boolean };
  replayBufferStartedAt: number | null;
}

type Tone = StreamSummary['tone'];
const SEVERITY: Record<Tone, number> = { success: 0, warning: 1, error: 2 };

const OUTPUT_NAMES: Record<string, string> = { youtube: 'YouTube', zoom: 'Zoom' };
const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * What the status bar says about Stream: running or failed outputs only, `null` when nothing is. Worst tone wins, so a
 * healthy recording never hides a failing stream.
 */
export function summarizeStreamActivity({ streamStatus, named, alsoLive, streamUnhealthy, recording, replayBufferStartedAt }: StreamActivity): StreamSummary | null {
  const parts: Array<{ text: string; tone: Tone }> = [];

  const name = named ? OUTPUT_NAMES[streamStatus.outputId ?? ''] : undefined;
  const tell = (text: string) => (name ? `${name}: ${lowerFirst(text)}` : text);

  if (streamStatus.state === 'error') {
    parts.push({ text: 'Stream failed', tone: 'error' });
  } else if (streamStatus.state === 'connecting') {
    const reason = streamStatus.startsAt === undefined ? 'connecting' : lowerFirst(streamStatus.message ?? 'waiting');
    parts.push({ text: tell(streamStatus.reconnectAttempt !== undefined ? 'Reconnecting' : `Not live yet · ${reason}`), tone: 'warning' });
  } else if (streamStatus.state === 'live' && streamStatus.notSending) {
    parts.push({ text: tell(streamStatus.unconfirmed ? 'Not sending' : 'Live · not sending'), tone: 'error' });
  } else if (streamStatus.state === 'live') {
    // The encoder totals include earlier incidents. They do not tell us whether delivery has recovered.
    const word = streamStatus.unconfirmed ? 'Sending' : 'Live';
    const hasFrameHistory = Boolean(streamStatus.droppedFrames || streamStatus.repeatedFrames);
    parts.push(streamUnhealthy
      ? { text: `${word} · stream unstable`, tone: 'warning' }
      : { text: hasFrameHistory ? word : `${word} · stream healthy`, tone: 'success' });
  }

  if (alsoLive) parts.push({ text: `${OUTPUT_NAMES[alsoLive.outputId ?? ''] ?? 'Stream'} ${alsoLive.unconfirmed ? 'sending' : 'live'}`, tone: 'success' });

  if (recording.finalizing) parts.push({ text: 'Saving recording', tone: 'warning' });
  else if (recording.startedAt !== null) parts.push(recording.pausedAt === null ? { text: 'Recording', tone: 'success' } : { text: 'Recording paused', tone: 'warning' });

  if (replayBufferStartedAt !== null) parts.push({ text: 'Replay buffer on', tone: 'success' });

  if (parts.length === 0) return null;
  return {
    text: parts.map((part) => part.text).join(' · '),
    tone: parts.reduce<Tone>((worst, part) => (SEVERITY[part.tone] > SEVERITY[worst] ? part.tone : worst), 'success'),
  };
}
