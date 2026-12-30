import type { StreamRuntimeStatus } from '@lumacast/stream-model';
import type { RecordingEvent } from '@lumacast/stream-studio';
import type { ObservabilityPort } from '../../contexts/observability-port';
import { OUTPUT_NAMES } from './stream-summary';

type RecordEvent = ObservabilityPort['record'];
type Statuses = Readonly<Record<string, StreamRuntimeStatus>>;

const nameOf = (outputId: string): string => OUTPUT_NAMES[outputId] ?? 'Stream';

/** Tells what changed at the outputs since the last call. */
export function createOutputWatcher(record: RecordEvent): (statuses: Statuses) => void {
  let previous: Statuses = {};
  /** Outputs that were live since they last started. */
  const wasLive = new Set<string>();

  function compare(id: string, before: StreamRuntimeStatus, now: StreamRuntimeStatus) {
    const output = nameOf(id);
    const tell = (message: string, details?: Record<string, unknown>, level?: 'warn' | 'error') => record('stream', message, { output, ...details }, level);
    const began = before.state !== now.state;

    if (began && now.state === 'error') tell('Stream failed', { reason: now.message }, 'error');
    else if (began && now.state === 'stopped' && before.state !== 'error') tell('Stream stopped');
    else if (began && now.state === 'live') {
      tell(wasLive.has(id) ? 'Stream reconnected' : now.unconfirmed ? 'Stream is sending' : 'Stream is live');
      wasLive.add(id);
    } else if (now.state === 'connecting') {
      const reconnecting = now.reconnectAttempt !== undefined;
      if (reconnecting && before.reconnectAttempt === undefined) tell('Stream lost its connection and is reconnecting', undefined, 'warn');
      else if (began && !reconnecting) tell('Stream is connecting');
    }

    if (now.notSending && !before.notSending) tell('Stream is not sending', undefined, 'warn');
    else if (before.notSending && !now.notSending && !began) tell('Stream is sending again');

    if (now.dataLoss && !before.dataLoss) tell('Part of the stream was lost', undefined, 'warn');

    const [lowered, was] = [now.reducedBitrateKbps, before.reducedBitrateKbps];
    if (now.state === 'live' || now.state === 'connecting') {
      if (lowered !== undefined && (was === undefined || lowered < was)) tell('Stream quality lowered', { kbps: lowered }, 'warn');
      else if (was !== undefined && (lowered === undefined || lowered > was)) tell('Stream quality raised', { kbps: lowered });
      if ((now.captureGeneration ?? 0) > (before.captureGeneration ?? 0)) tell('Video encoder restarted', undefined, 'warn');
    }

    if (now.zoomSpotlightWarning && now.zoomSpotlightWarning !== before.zoomSpotlightWarning) {
      tell('Spotlight not available', { reason: now.zoomSpotlightWarning }, 'warn');
    }
    if (now.state === 'stopped' || now.state === 'error') wasLive.delete(id);
  }

  return (statuses) => {
    for (const [id, now] of Object.entries(statuses)) {
      const before = previous[id] ?? { state: 'stopped' };
      if (before !== now) compare(id, before, now);
    }
    previous = statuses;
  };
}

type SourceStatuses = Readonly<Record<string, { state: string; message?: string }>>;

/** Tells when a source loses its picture and when it is back. One that never had anything to show is not news. */
export function createSourceWatcher(record: RecordEvent): (statuses: SourceStatuses, nameOfSource: (id: string) => string | undefined) => void {
  let previous: SourceStatuses = {};
  const lost = new Set<string>();
  return (statuses, nameOfSource) => {
    for (const id of lost) if (!(id in statuses)) lost.delete(id);
    for (const [id, now] of Object.entries(statuses)) {
      const before = previous[id];
      if (now.state === 'unavailable' && before && before.state !== 'unavailable' && !lost.has(id)) {
        lost.add(id);
        record('stream', 'Source stopped working', { source: nameOfSource(id), reason: now.message }, 'warn');
      } else if (now.state === 'ready' && lost.delete(id)) {
        record('stream', 'Source works again', { source: nameOfSource(id) });
      }
    }
    previous = statuses;
  };
}

const RECORDING_WORDS: Record<RecordingEvent['output'], string> = { recording: 'Recording', replay: 'Replay buffer' };

export function recordRecordingEvent(record: RecordEvent, event: RecordingEvent): void {
  const name = RECORDING_WORDS[event.output];
  if (event.type === 'failed') record('recording', `${name} failed`, { reason: event.error }, 'error');
  else if (event.type === 'saved') record('recording', event.output === 'replay' ? 'Replay saved' : 'Recording saved', { file: event.file });
  else record('recording', `${name} ${event.type}`);
}
