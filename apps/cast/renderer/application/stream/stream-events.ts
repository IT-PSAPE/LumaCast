import type { StreamRuntimeStatus } from '@lumacast/stream-model';
import type { RecordingEvent, SourceReport } from '@lumacast/stream-studio';
import type { ObservabilityPort } from '../../contexts/observability-port';
import { OUTPUT_NAMES } from './stream-summary';

type RecordEvent = ObservabilityPort['record'];
type Statuses = Readonly<Record<string, StreamRuntimeStatus>>;

const nameOf = (outputId: string): string => OUTPUT_NAMES[outputId] ?? 'Stream';

const REDUCED_FOR = { connection: 'The internet connection could not keep up', computer: 'This computer could not keep up' } as const;

/** What is known of one output since it was started. A status while reconnecting leaves most of it out. */
interface OutputHistory {
  wasLive: boolean;
  reducedKbps: number | undefined;
  behind: boolean;
  lostPart: boolean;
  captureGeneration: number;
}
const newHistory = (): OutputHistory => ({ wasLive: false, reducedKbps: undefined, behind: false, lostPart: false, captureGeneration: 0 });

/** Tells what changed at the outputs since the last call. */
export function createOutputWatcher(record: RecordEvent): (statuses: Statuses) => void {
  let previous: Statuses = {};
  const histories = new Map<string, OutputHistory>();

  function compare(id: string, before: StreamRuntimeStatus, now: StreamRuntimeStatus) {
    const output = nameOf(id);
    const tell = (message: string, details?: Record<string, unknown>, level?: 'warn' | 'error') => record('stream', message, { output, ...details }, level);
    const began = before.state !== now.state;

    if (now.state === 'error' || now.state === 'stopped') {
      if (began && now.state === 'error') tell('Stream failed', { reason: now.message }, 'error');
      else if (began && before.state !== 'error') tell('Stream stopped');
      histories.delete(id);
      return;
    }

    if (began && now.state === 'connecting' && now.reconnectAttempt === undefined) {
      histories.set(id, newHistory());
      tell('Stream is connecting');
    }
    const known = histories.get(id) ?? newHistory();
    histories.set(id, known);

    if (now.state === 'connecting' && now.reconnectAttempt !== undefined && before.reconnectAttempt === undefined) {
      const interrupted = now.captureGeneration !== undefined ? 'Stream was interrupted because its video encoder failed' : 'Stream lost its connection and is reconnecting';
      tell(known.wasLive ? interrupted : 'Stream could not connect and is trying again', undefined, 'warn');
    }
    if (now.captureGeneration !== undefined && now.captureGeneration > known.captureGeneration) {
      known.captureGeneration = now.captureGeneration;
      tell('Video encoder restarted', undefined, 'warn');
    }
    if (now.dataLoss && !known.lostPart) {
      known.lostPart = true;
      tell('Part of the stream was lost', undefined, 'warn');
    }
    if (now.zoomSpotlightWarning && now.zoomSpotlightWarning !== before.zoomSpotlightWarning) {
      tell('Spotlight not available', { reason: now.zoomSpotlightWarning }, 'warn');
    }
    if (now.state !== 'live') return;

    if (began) {
      tell(known.wasLive ? 'Stream reconnected' : now.unconfirmed ? 'Stream is sending' : 'Stream is live');
      known.wasLive = true;
    }
    if (now.notSending && !before.notSending) tell('Stream is not sending', undefined, 'warn');
    else if (before.notSending && !now.notSending && !began) tell('Stream is sending again');

    const { reducedBitrateKbps: reduced, behindMs } = now;
    if (reduced !== known.reducedKbps) {
      if (reduced !== undefined && (known.reducedKbps === undefined || reduced < known.reducedKbps)) {
        tell('Stream quality lowered', { kbps: reduced, reason: now.reducedFor && REDUCED_FOR[now.reducedFor] }, 'warn');
      } else tell('Stream quality raised', { kbps: reduced });
      known.reducedKbps = reduced;
    }
    if ((behindMs !== undefined) !== known.behind) {
      known.behind = behindMs !== undefined;
      if (known.behind) tell('Stream fell behind and is catching up', { behindMs }, 'warn');
      else tell('Stream has caught up');
    }
  }

  return (statuses) => {
    for (const [id, now] of Object.entries(statuses)) {
      const before = previous[id] ?? { state: 'stopped' };
      if (before !== now) compare(id, before, now);
    }
    previous = statuses;
  };
}

/** Tells when a source fails and when it works again. */
export function createSourceWatcher(record: RecordEvent): (reports: readonly SourceReport[]) => void {
  /** `failed` stays through further attempts, until the source has something to show. */
  const known = new Map<string, { state: NonNullable<SourceReport['status']>['state'] | 'idle'; message?: string; worked: boolean; failed: boolean }>();

  return (reports) => {
    const present = new Set(reports.map(({ id }) => id));
    for (const id of known.keys()) if (!present.has(id)) known.delete(id);
    for (const { id, name, status } of reports) {
      const before = known.get(id);
      if (!status) {
        if (before) known.set(id, { ...before, state: 'idle' });
        continue;
      }
      const { state, message } = status;
      const works = state === 'ready' || state === 'warning';
      let failed = before?.failed ?? false;
      if (state === 'unavailable') {
        // Without an attempt before it, there is nothing set up to show.
        if (before && !failed && before.state !== 'unavailable') {
          failed = true;
          record('stream', before.state === 'ready' || before.state === 'warning' ? 'Source stopped working' : 'Source could not start', { source: name, reason: message }, 'warn');
        }
      } else if (works) {
        if (failed) record('stream', before?.worked ? 'Source works again' : 'Source works now', { source: name });
        failed = false;
        if (state === 'warning' && (before?.state !== 'warning' || before.message !== message)) {
          record('stream', 'Source works only in part', { source: name, reason: message }, 'warn');
        }
      }
      known.set(id, { state, message, worked: works || (before?.worked ?? false), failed });
    }
  };
}

const RECORDING_WORDS: Record<RecordingEvent['output'], string> = { recording: 'Recording', replay: 'Replay buffer' };

export function recordRecordingEvent(record: RecordEvent, event: RecordingEvent): void {
  const name = RECORDING_WORDS[event.output];
  if (event.type === 'save-failed') record('recording', event.output === 'replay' ? 'Replay could not be saved' : 'Recording could not be saved', { reason: event.error }, 'error');
  else if (event.type === 'failed') record('recording', `${name} failed`, { reason: event.error }, 'error');
  else if (event.type === 'saved' && event.partial) record('recording', 'Part of the recording was saved', { file: event.file }, 'warn');
  else if (event.type === 'saved') record('recording', event.output === 'replay' ? 'Replay saved' : 'Recording saved', { file: event.file });
  else record('recording', `${name} ${event.type}`);
}
