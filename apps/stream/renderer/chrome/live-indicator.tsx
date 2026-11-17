import { useEffect, useRef, useState } from 'react';
import { Badge, StatusDot } from '@lumacast/ui';
import { Tally } from './tally';
import type { StreamRuntimeStatus } from '../../shared/desktop-api';

export type LiveIndicatorModel =
  | { kind: 'idle' }
  | { kind: 'connecting'; label: string }
  | { kind: 'reconnecting'; label: string }
  | { kind: 'live'; label: string };

/** Dropped frames at or above this count turn the chip amber. */
export const DROPPED_FRAMES_WARNING_THRESHOLD = 30;

export interface LiveIndicatorState {
  streamStatus: StreamRuntimeStatus;
  streamDuration: string;
  reconnectCount: number;
  recording: 'off' | 'recording' | 'paused' | 'finalizing';
  recordingDuration: string;
}

/**
 * Collapses stream/recording state into the single on-air chip text.
 * Reconnecting outranks everything: it is the one state an operator must
 * never miss. Red means on air, per the suite tally contract.
 */
export const DATA_LOSS_LABEL = 'Some video was lost while reconnecting';

export function liveIndicatorModel(state: LiveIndicatorState): { stream: LiveIndicatorModel; recording: string | null; dropped: { label: string; warning: boolean } | null; dataLoss: boolean } {
  const { streamStatus: status } = state;
  let stream: LiveIndicatorModel = { kind: 'idle' };
  if (status.state === 'connecting' && status.reconnectAttempt !== undefined) {
    const retry = status.nextRetryMs !== undefined ? ` · retry in ${Math.max(1, Math.ceil(status.nextRetryMs / 1000))}s` : '';
    stream = { kind: 'reconnecting', label: `RECONNECTING · attempt ${status.reconnectAttempt}${retry}` };
  } else if (status.state === 'connecting') {
    stream = { kind: 'connecting', label: 'CONNECTING' };
  } else if (status.state === 'live') {
    const reconnects = state.reconnectCount > 0 ? ` · ${state.reconnectCount} reconnect${state.reconnectCount === 1 ? '' : 's'}` : '';
    stream = { kind: 'live', label: `LIVE ${state.streamDuration}${status.bitrateKbps ? ` · ${status.bitrateKbps} kb/s` : ''}${reconnects}` };
  }
  const recording = state.recording === 'recording' ? `REC ${state.recordingDuration}`
    : state.recording === 'paused' ? `REC PAUSED ${state.recordingDuration}`
      : state.recording === 'finalizing' ? 'REC FINALIZING' : null;
  const droppedFrames = stream.kind === 'live' ? status.droppedFrames ?? 0 : 0;
  const dropped = droppedFrames > 0
    ? { label: `${droppedFrames} dropped`, warning: droppedFrames >= DROPPED_FRAMES_WARNING_THRESHOLD }
    : null;
  return { stream, recording, dropped, dataLoss: stream.kind !== 'idle' && status.dataLoss === true };
}

function streamPhase(state: LiveIndicatorState): string {
  const { streamStatus: status } = state;
  if (status.state === 'connecting') return status.reconnectAttempt !== undefined ? `reconnecting:${status.reconnectAttempt}` : 'connecting';
  return status.state;
}

/**
 * Plain-language announcement for a change between two snapshots, or '' when
 * nothing an operator needs to hear changed. Contains no ticking clock.
 */
export function describeLiveTransition(prev: LiveIndicatorState | null, next: LiveIndicatorState): string {
  const before = prev ? streamPhase(prev) : 'stopped';
  const after = streamPhase(next);
  const parts: string[] = [];
  if (before !== after) {
    if (after.startsWith('reconnecting:')) parts.push(`Stream reconnecting, attempt ${after.split(':')[1]}`);
    else if (after === 'connecting') parts.push('Stream connecting');
    else if (after === 'live') parts.push(before.startsWith('reconnecting') ? 'Stream reconnected and live' : 'Stream is live');
    else if (after === 'error') parts.push(`Stream failed${next.streamStatus.message ? `: ${next.streamStatus.message}` : ''}`);
    else if (after === 'stopped' && before !== 'error') parts.push('Stream stopped');
  }
  if (!(prev?.streamStatus.dataLoss === true && streamPhase(prev) !== 'stopped') && after !== 'stopped' && after !== 'error' && next.streamStatus.dataLoss === true) parts.push(DATA_LOSS_LABEL);
  const warnBefore = (prev?.streamStatus.droppedFrames ?? 0) >= DROPPED_FRAMES_WARNING_THRESHOLD;
  const warnAfter = after === 'live' && (next.streamStatus.droppedFrames ?? 0) >= DROPPED_FRAMES_WARNING_THRESHOLD;
  if (!warnBefore && warnAfter) parts.push('Encoder is dropping frames');
  const recBefore = prev?.recording ?? 'off';
  if (recBefore !== next.recording) {
    if (next.recording === 'recording') parts.push(recBefore === 'paused' ? 'Recording resumed' : 'Recording started');
    else if (next.recording === 'paused') parts.push('Recording paused');
    else if (next.recording === 'finalizing') parts.push('Recording stopped, finalizing');
    else if (recBefore === 'finalizing') parts.push('Recording saved');
    else parts.push('Recording stopped');
  }
  return parts.join('. ');
}

/**
 * Always-visible on-air indicator for the title bar. The visible chips are
 * hidden from assistive tech (the clock would re-announce twice a second); a
 * polite live region announces only state changes.
 */
export function LiveIndicator(state: LiveIndicatorState) {
  const { stream, recording, dropped, dataLoss } = liveIndicatorModel(state);
  const failed = state.streamStatus.state === 'error';
  const previous = useRef<LiveIndicatorState | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const signature = `${streamPhase(state)}|${state.recording}|${dropped?.warning ?? false}|${dataLoss}`;
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    const latest = stateRef.current;
    const message = describeLiveTransition(previous.current, latest);
    previous.current = latest;
    if (message) setAnnouncement(message);
  }, [signature]);
  return (
    <div className="flex items-center gap-2" data-live-state={stream.kind}>
      <span role="status" aria-live="polite" className="sr-only">{announcement}</span>
      <div className="flex items-center gap-2" aria-hidden="true">
        {stream.kind === 'live' && <Tally state="live" label={stream.label} />}
        {dataLoss && <Tally state="warning" label="VIDEO LOST" />}
        {dropped && (dropped.warning
          ? <Tally state="warning" label={dropped.label} />
          : <Badge variant="soft" tone="neutral">{dropped.label}</Badge>)}
        {stream.kind === 'reconnecting' && <Tally state="warning" pulse label={stream.label} />}
        {stream.kind === 'connecting' && <Tally state="warning" label={stream.label} />}
        {failed && stream.kind === 'idle' && <Badge variant="solid" tone="error">STREAM FAILED</Badge>}
        {recording && (state.recording === 'recording'
          ? <Tally state="recording" label={recording} />
          : state.recording === 'paused'
            ? <Tally state="warning" label={recording} />
            : <Badge variant="soft" tone="error"><StatusDot tone="error" />{recording}</Badge>)}
        {stream.kind === 'idle' && !failed && !recording && <Tally state="idle" label="OFF AIR" />}
      </div>
    </div>
  );
}
