import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import { getStreamService, resolveStreamDestination, updateStreamServiceSettings, validateStreamServiceSettings, createDefaultStreamServiceSettings, youtubeStreamSettings, type StreamAPI, type StreamOutputSettings, type StreamProject, type StreamRuntimeStatus, type StreamServiceSettings } from '@lumacast/stream-model';
import type { StreamServiceId } from '@lumacast/stream-model';
import { toast } from '@lumacast/ui';
import type { AudioMixerEngine } from '../../audio/audio-mixer';
import { buildStreamOutputSettings, aggregateOutputStatuses, outputFailureMessage, outputInTrouble, visibleOutputStatus } from './output-status';
import { useZoomOutput, type ActiveZoomStreaming } from './zoom-output';
import { friendlyError, ipcErrorMessage } from '../../shared/friendly-error';
import { asksToReconnect, dismissProblem, showProblem } from '../../shared/problem';
import { providerSessions } from '../../shared/provider-session';
import { ChunkHealthMonitor } from './chunk-health';
import { useStreamHealth, type StreamHealth } from './use-stream-health';
import { MediaBacklogError, MediaChunkQueue } from '../../output/media-chunk-queue';
import { createEncodedProgramRecorder, findProgramEncoder, type ProgramRecorder } from '../../output/encoded-program-recorder';
import { createProgramVideoCapture, stopProgramCapture } from '../../output/program-video-capture';

interface ActiveStreaming {
  id: string;
  outputId: string;
  /** The YouTube stream it feeds, or '' for a server and key. */
  broadcastId: string;
  /** Viewers have seen it. A YouTube stream that ends after this can never be started again. */
  wentLive: boolean;
  recorder: ProgramRecorder;
  captureGeneration: number;
  restartCapture: (generation: number, settings?: StreamOutputSettings, unreadable?: boolean) => void;
  captureStream: MediaStream;
  startedAt: number;
  /** When the timer of a stream that never lost its connection would have started. Null before it is live. */
  liveSince: number | null;
  writeQueue: MediaChunkQueue;
  discardWrites: boolean;
  /** A new capture has been asked for and has not started yet. */
  recovering: boolean;
  /** It is over, whoever ended it: whatever stops now stays stopped. */
  ending: boolean;
  /** The operator asked for it to end, so nothing that goes wrong now may offer to start it again. */
  stopRequested: boolean;
  failure: unknown;
  health: ChunkHealthMonitor;
}

/** The timer follows what the host says was sent, but not each small wobble of it. */
const TIMER_TOLERANCE_MS = 1_500;
/** A recorder that has delivered nothing after this long is not going to. */
const SILENT_CAPTURE_MS = 8_000;

/** A capture that overloads the computer this soon after another one did gains nothing from yet another. */
const OVERLOADED_AGAIN_MS = 60_000;

const saysItEnded = (message = ''): boolean => /\bstream has ended\./i.test(message);
/** Ending it now also ends its YouTube stream, for good. */
const endsForGood = (active: ActiveStreaming): boolean => active.wentLive && active.broadcastId !== '';

const STREAM_DRAIN_TIMEOUT_MS = 5_000;
/** A connection that was behind is given time to send the end. */
const STREAM_STOP_TIMEOUT_MS = 45_000;
const STREAM_TIMESLICE_MS = 500;
/**
 * What a recorder hands to the host where the programme cannot be encoded for the service directly. The host encodes it
 * again. The first supported one is used and a
 * recorder that fails moves on to the next. H.264 comes first because most computers have hardware for it and it takes
 * the least work from the others; VP9 takes the most, and an encoder that cannot keep up breaks the stream.
 */
const CAPTURE_TYPES = ['video/x-matroska;codecs=avc1,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'];
function liveTitle(outputId: string, unconfirmed = false): string {
  if (outputId === 'zoom') return 'Live in Zoom';
  if (outputId !== 'youtube') return 'Stream is live';
  return unconfirmed ? 'Sending to YouTube' : 'Live on YouTube';
}
/** The capture never leaves the computer, so it may be much finer than what is sent. */
const CAPTURE_BITRATE_FACTOR = 2;

async function waitForStreamTask<T>(task: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error(message)), timeoutMs); }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/** A bound YouTube stream can require a lower rate than the project requests. */
function waitForOutputFrameRate(api: StreamAPI, outputId: string, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => undefined as void;
    const finish = (rate?: number, error?: unknown) => {
      window.clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(rate!);
    };
    const onAbort = () => finish(undefined, signal.reason);
    const timer = window.setTimeout(() => finish(undefined, new Error('The streaming encoder did not provide its frame rate. Try again.')), 5_000);
    unsubscribe = api.onStreamStatus((status) => {
      if (status.outputId !== outputId) return;
      if (status.state === 'error' || status.state === 'stopped') {
        finish(undefined, new Error(status.message ?? 'The streaming encoder stopped.'));
      } else if (typeof status.frameRate === 'number' && Number.isFinite(status.frameRate) && status.frameRate > 0) {
        finish(status.frameRate);
      }
    });
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

export interface UseStreamingParams {
  isClosing?: () => boolean;
  hasProviderOperations?: () => boolean;
  /** Whether this operator may control Stream now; says why not. For buttons in notifications, which outlive the screen they came from. */
  mayControl?: () => boolean;
  api: StreamAPI;
  project: StreamProject | null;
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  ensureMixer: () => AudioMixerEngine;
  setActionError: (message: string) => void;
}

export interface UseStreamingResult {
  cancelPendingStarts: () => void;
  streamingStartedAt: number | null;
  streamStatus: StreamRuntimeStatus;
  /** The output that does not get through now, also while another is live. */
  troubledOutput: StreamRuntimeStatus | undefined;
  /** Last stream-service settings save failure (for example the key could not be stored securely), or null. */
  streamSettingsSaveError: string | null;
  outputStatuses: Record<string, StreamRuntimeStatus>;
  activeOutputIds: string[];
  outputStartedAt: Record<string, number>;
  reconnectCount: number;
  /** Per-output encode-pipeline health (chunk spacing, jitter, IPC queue depth, stalls), refreshed once a second while streaming. */
  streamHealth: StreamHealth;
  streamDialogOpen: boolean;
  setStreamDialogOpen: Dispatch<SetStateAction<boolean>>;
  openStreamDialog: () => void;
  streamServiceSettings: StreamServiceSettings;
  streamServiceSettingsLoaded: boolean;
  retryStreamServiceSettings: (() => void) | null;
  setStreamServiceSettings: Dispatch<SetStateAction<StreamServiceSettings>>;
  /** Registers the visible settings draft to be committed before a shutdown save. */
  registerSettingsCommit: (commit: () => void | Promise<void>) => () => void;
  /** Commits the visible draft and waits for the latest service settings to be saved. */
  flushSettings: () => Promise<void>;
  streamServiceLabel: string;
  startStreaming: (destination: string, settings: StreamOutputSettings, outputId?: string) => Promise<void>;
  startPreparedStreaming: (startOutput: () => Promise<string>, outputId: string, settings?: StreamOutputSettings, broadcastId?: string) => Promise<void>;
  stopStreaming: (outputId?: string) => void;
  goLive: () => void;
  goLiveForService: (service: StreamServiceId | 'zoom') => void;
  startSelectedDestinations: () => void;
  /** Whether a stream is currently connecting or live — feeds `useWorkspace`'s collection/profile-switch gate. */
  isActive: () => boolean;
  /** Whether this one output is starting, connecting or live. Selection locks apply per output, never to the others. */
  isOutputActive: (outputId: string) => boolean;
}

/** Live streaming: destination/key settings (loaded from and saved to the stream-settings store), start/stop, and connection status. */
export function useStreaming(params: UseStreamingParams): UseStreamingResult {
  const { api, project, programCanvasRef, ensureMixer, setActionError, mayControl = () => true } = params;
  const retryOutput = useRef<(outputId: string) => void>(() => undefined);
  /** Offers to start the output again, unless there is something else to repeat, or nothing (null). */
  const reportFailure = useCallback((outputId: string, message: string, retry: (() => void) | null = () => retryOutput.current(outputId)) => {
    const session = outputId === 'youtube' || outputId === 'zoom' ? providerSessions(api)[outputId] : null;
    if (session && asksToReconnect(message)) session.signInExpired(message);
    // The account's own notification may say the same.
    dismissProblem(`${outputId}-account`);
    showProblem(`${outputId}-output`, message, {
      openExternal: (url) => api.openExternal(url),
      onRetry: retry ?? undefined,
      onReconnect: session ? () => void session.reconnect() : undefined,
    });
  }, [api]);

  const [streamingStartedAt, setStreamingStartedAt] = useState<number | null>(null);
  const [outputStatuses, setOutputStatuses] = useState<Record<string, StreamRuntimeStatus>>({});
  const [streamSettingsSaveError, setStreamSettingsSaveError] = useState<string | null>(null);
  const [reconnectCounts, setReconnectCounts] = useState<Record<string, number>>({});
  const [streamDialogOpen, setStreamDialogOpen] = useState(false);
  const [streamServiceSettings, setStreamServiceSettingsState] = useState<StreamServiceSettings>(createDefaultStreamServiceSettings);
  const latestSettingsRef = useRef(streamServiceSettings);
  const setStreamServiceSettings = useCallback<Dispatch<SetStateAction<StreamServiceSettings>>>((update) => {
    const next = typeof update === 'function' ? update(latestSettingsRef.current) : update;
    latestSettingsRef.current = next;
    setStreamServiceSettingsState(next);
  }, []);
  /** Takes a YouTube stream that is over off the channel card, so that nobody is offered one that cannot start. */
  const forgetBroadcast = useCallback((broadcastId: string) => {
    if (!broadcastId) return;
    providerSessions(api).youtube.setItems((broadcasts) => broadcasts.filter(({ id }) => id !== broadcastId));
    setStreamServiceSettings((current) => current.youtube.broadcastId === broadcastId ? updateStreamServiceSettings(current, { youtube: { ...current.youtube, broadcastId: '' } }) : current);
  }, [api, setStreamServiceSettings]);
  const [streamServiceSettingsLoaded, setStreamServiceSettingsLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retryLoad = useCallback(() => {
    setLoadFailed(false);
    setAttempt(value => value + 1);
  }, []);

  const streaming = useRef(new Map<string, ActiveStreaming>());
  const endActive = useRef<(active: ActiveStreaming) => void>(() => undefined);
  const zoomStreaming = useRef<ActiveZoomStreaming | null>(null);
  const startingOutputs = useRef(new Set<string>());
  const cancelledStartingOutputs = useRef(new Set<string>());
  const frameRateWaits = useRef(new Map<string, AbortController>());
  const outputStatusRef = useRef<Record<string, StreamRuntimeStatus>>({});
  const outputsEverLive = useRef(new Set<string>());
  const reducedTold = useRef<Record<string, number | undefined>>({});
  const mountedRef = useRef(true);

  // Guards the debounced save effect below from firing before the load below
  // resolves: `streamServiceSettings` starts out holding client-side defaults,
  // and without this, the save effect's 600ms timer could write those defaults
  // over the real stored settings if it fires before the load settles.
  const streamServiceSettingsLoadedRef = useRef(false);
  const savedSettingsRef = useRef<StreamServiceSettings | null>(null);
  const settingsSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const settingsCommits = useRef(new Set<() => void | Promise<void>>());

  const refreshStreamingStartedAt = () => {
    const startedAt = [
      ...[...streaming.current.values()].map((active) => active.startedAt),
      ...(zoomStreaming.current ? [zoomStreaming.current.startedAt] : []),
    ];
    setStreamingStartedAt(startedAt.length ? Math.min(...startedAt) : null);
  };

  const { disposeZoomStreaming, actions: zoomActions, startZoomStreaming } = useZoomOutput({
    api, mountedRef, startingOutputs, cancelledStartingOutputs, outputsEverLive, outputStatusRef,
    setOutputStatuses, setReconnectCounts, refreshStreamingStartedAt, setActionError, reportFailure, zoomStreaming,
  }, { project, programCanvasRef, ensureMixer, setStreamDialogOpen, isClosing: params.isClosing });


  useEffect(() => {
    let active = true;
    void api.loadStreamServiceSettings().then((settings) => {
      if (!active) return;
      streamServiceSettingsLoadedRef.current = true;
      savedSettingsRef.current = settings;
      setStreamServiceSettings(settings);
      setStreamServiceSettingsLoaded(true);
    }).catch((error) => {
      if (!active) return;
      setLoadFailed(true);
      setActionError(`Stream service settings could not be loaded: ${friendlyError(error)}`);
    });
    return () => { active = false; };
  }, [api, attempt, setActionError, setStreamServiceSettings]);

  const saveSettings = useCallback((): Promise<void> => {
    if (!streamServiceSettingsLoadedRef.current) return Promise.resolve();
    const settings = latestSettingsRef.current;
    const saving = settingsSaveQueue.current.then(async () => {
      if (savedSettingsRef.current === settings) return;
      try {
        await api.saveStreamServiceSettings(settings);
        savedSettingsRef.current = settings;
        setStreamSettingsSaveError(null);
      } catch (error) {
        const message = ipcErrorMessage(error);
        setStreamSettingsSaveError(message);
        // A locked keychain must leave the encrypted file untouched. Keep the
        // edits in memory and let the operator close the app to unlock it.
        const errorName = error instanceof Error ? error.name + ' ' + error.message : '';
        if (errorName.includes('StreamCredentialsLockedError')) {
          savedSettingsRef.current = settings;
          setActionError(message);
          return;
        }
        if (errorName.includes('StreamKeyNotPersistedError')) {
          savedSettingsRef.current = settings;
          return;
        }
        throw error;
      }
    });
    settingsSaveQueue.current = saving.catch(() => undefined);
    return saving;
  }, [api, setActionError]);

  const registerSettingsCommit = useCallback((commit: () => void | Promise<void>) => {
    settingsCommits.current.add(commit);
    return () => { settingsCommits.current.delete(commit); };
  }, []);

  const flushSettings = useCallback(async () => {
    // Commit buffered page edits and let React publish any service changes before reading the latest value.
    const pending: Promise<void>[] = [];
    flushSync(() => {
      for (const commit of settingsCommits.current) {
        const saving = commit();
        if (saving) pending.push(saving);
      }
    });
    await Promise.all([...pending, saveSettings()]);
  }, [saveSettings]);

  useEffect(() => {
    if (!streamServiceSettingsLoaded) return;
    const timer = window.setTimeout(() => {
      void saveSettings().catch(() => undefined);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [saveSettings, streamServiceSettings, streamServiceSettingsLoaded]);

  useEffect(() => api.onStreamStatus((status) => {
    const outputId = status.outputId ?? 'primary';
    // The host still flushes what it has. To the operator the stream they ended is over.
    if (streaming.current.get(outputId)?.stopRequested && (status.state === 'live' || status.state === 'connecting')) return;
    if (status.captureGeneration !== undefined) {
      streaming.current.get(outputId)?.restartCapture(status.captureGeneration, status.captureSettings, status.captureUnreadable);
    }
    const previousStatus = outputStatusRef.current[outputId];
    const previousState = previousStatus?.state ?? 'stopped';
    // Spotlight updates arrive from main while the renderer owns the Zoom frame counters.
    const ownStream = streaming.current.get(outputId);
    const visibleStatus: StreamRuntimeStatus = outputId === 'youtube' && status.state === 'live' && ownStream?.broadcastId === ''
      ? { ...status, unconfirmed: true }
      : outputId === 'zoom' && status.state === 'live' && previousStatus?.state === 'live'
      ? { ...status, droppedFrames: status.droppedFrames ?? previousStatus.droppedFrames }
      : visibleOutputStatus(status, outputId);
    outputStatusRef.current[outputId] = visibleStatus;
    setOutputStatuses((previous) => ({ ...previous, [outputId]: visibleStatus }));
    // Only a live status says it, so what is said in between counts for nothing.
    const told = reducedTold.current[outputId];
    if (visibleStatus.state !== 'connecting') reducedTold.current[outputId] = visibleStatus.reducedBitrateKbps;
    if (visibleStatus.reducedBitrateKbps !== undefined && told !== visibleStatus.reducedBitrateKbps) {
      toast({ id: `${outputId}-quality`, title: 'Stream quality lowered', description: visibleStatus.reducedFor === 'connection' ? 'The internet connection could not keep up.' : 'This computer could not keep up.', tone: 'warning' });
    }
    if (visibleStatus.state === 'live') {
      if (!outputsEverLive.current.has(outputId)) toast({ id: `${outputId}-live`, title: liveTitle(outputId, visibleStatus.unconfirmed), tone: 'success' });
      // Count reconnects independently so one destination cannot affect another.
      if (previousState === 'connecting' && outputsEverLive.current.has(outputId)) {
        setReconnectCounts((counts) => ({ ...counts, [outputId]: (counts[outputId] ?? 0) + 1 }));
      }
      outputsEverLive.current.add(outputId);
      const active = streaming.current.get(outputId);
      if (active) {
        active.wentLive = true;
        const since = Date.now() - (visibleStatus.liveMs ?? 0);
        if (active.liveSince === null || Math.abs(since - active.liveSince) > TIMER_TOLERANCE_MS) active.liveSince = since;
      }
    } else if (visibleStatus.state === 'stopped') {
      outputsEverLive.current.delete(outputId);
      setReconnectCounts((counts) => {
        if (!(outputId in counts)) return counts;
        const next = { ...counts };
        delete next[outputId];
        return next;
      });
    }
    if (visibleStatus.state === 'error') {
      const active = streaming.current.get(outputId);
      const over = active !== undefined && (endsForGood(active) || saysItEnded(visibleStatus.message));
      if (visibleStatus.message) reportFailure(outputId, visibleStatus.message, active?.stopRequested || over ? null : undefined);
      if (outputId === 'zoom' && zoomStreaming.current) zoomActions.current.disposeActive(false);
      else if (active) {
        if (over) forgetBroadcast(active.broadcastId);
        endActive.current(active);
      }
    } else if (visibleStatus.state === 'live' && outputId === 'zoom' && previousState !== 'live') {
      zoomActions.current.startActiveMedia();
    } else if (visibleStatus.state === 'stopped' && outputId === 'zoom') {
      zoomActions.current.disposeActive(false);
    }
  }), [api, forgetBroadcast, reportFailure, zoomActions]);

  const chosenBroadcastId = streamServiceSettings.youtube.broadcastId;
  useEffect(() => {
    // What went wrong with the last stream says nothing about the one chosen now.
    if (!chosenBroadcastId || outputStatusRef.current.youtube?.state !== 'error') return;
    const stopped = { state: 'stopped' as const, outputId: 'youtube' };
    outputStatusRef.current.youtube = stopped;
    setOutputStatuses((previous) => ({ ...previous, youtube: stopped }));
    dismissProblem('youtube-output');
  }, [chosenBroadcastId]);

  useEffect(() => {
    mountedRef.current = true;
    // These collections are mutated in place and never reassigned.
    const starting = startingOutputs.current;
    const cancelledStarting = cancelledStartingOutputs.current;
    const rateWaits = frameRateWaits.current;
    const activeStreams = streaming.current;
    const disposeZoom = () => zoomActions.current.disposeActive(true);
    const end = (active: ActiveStreaming) => endActive.current(active);
    return () => {
      mountedRef.current = false;
      for (const outputId of starting) cancelledStarting.add(outputId);
      for (const controller of rateWaits.values()) controller.abort();
      for (const active of activeStreams.values()) end(active);
      disposeZoom();
    };
  }, [api, zoomActions]);

  /** Ends an output that is running, after the media it still holds. */
  endActive.current = (active) => {
    if (active.ending) return;
    active.ending = true;
    const { recorder } = active;
    if (recorder.state === 'recording') {
      // Its last piece comes before this.
      recorder.addEventListener('stop', () => void finishActive(active), { once: true });
      recorder.stop();
    } else void finishActive(active);
    stopProgramCapture(active.captureStream);
  };

  const finishActive = async (active: ActiveStreaming): Promise<void> => {
    const { outputId } = active;
    // While a new capture is on its way, nothing takes what is left of the old one.
    if (!active.recovering) {
      try {
        // Preserve the final recorder chunk when writes are healthy. If a
        // write stalls, stop the host independently and abandon queued data.
        await waitForStreamTask(active.writeQueue.drain(), STREAM_DRAIN_TIMEOUT_MS, 'Stream media did not finish writing in time.');
      } catch (error) {
        console.warn(`[Stream] Output "${outputId}": ${friendlyError(error)}`);
      }
    }
    active.discardWrites = true;
    try {
      await endInHost(active);
    } finally {
      if (streaming.current.get(outputId) === active) streaming.current.delete(outputId);
      if (mountedRef.current) {
        refreshStreamingStartedAt();
        // Another output may keep the start time as it was, and this one is free again.
        setOutputStatuses((previous) => ({ ...previous }));
      }
    }
  };

  /** Ends an output in the host. A stop that fails can be repeated: the host keeps what is left to end. */
  const endInHost = async (active: ActiveStreaming): Promise<void> => {
    const { id, outputId } = active;
    const settle = (status: StreamRuntimeStatus) => {
      const current = streaming.current.get(outputId);
      if (!mountedRef.current || startingOutputs.current.has(outputId) || (current && current !== active)) return;
      outputStatusRef.current[outputId] = status;
      setOutputStatuses((previous) => ({ ...previous, [outputId]: status }));
    };
    try {
      const over = await waitForStreamTask(api.stopStreaming(id), STREAM_STOP_TIMEOUT_MS, 'The streaming encoder did not stop in time.');
      if (over) {
        forgetBroadcast(active.broadcastId);
        // Its notification may still offer to start it again, which would now go to a saved stream key.
        const failed = outputStatusRef.current[outputId];
        if (failed?.state === 'error' && failed.message && !active.stopRequested && !endsForGood(active) && !saysItEnded(failed.message)) reportFailure(outputId, failed.message, null);
      }
      if (!streaming.current.has(outputId)) settle({ state: 'stopped', outputId });
    } catch (error) {
      const message = outputFailureMessage(outputId, active.failure ?? error, `${outputId === 'youtube' ? 'YouTube' : 'Stream'} output could not stop cleanly. Try again.`);
      reportFailure(outputId, outputId === 'youtube' ? message : `Stream could not stop cleanly: ${message}`, active.stopRequested || endsForGood(active) ? () => {
        if (!mayControl()) return;
        dismissProblem(`${outputId}-output`);
        void endInHost(active);
      } : undefined);
      settle({ state: 'error', outputId, message });
    }
  };

  const startPreparedStreaming = async (startOutput: () => Promise<string>, outputId: string, settings?: StreamOutputSettings, broadcastId = '') => {
    if (params.isClosing?.() || !project || streaming.current.has(outputId) || startingOutputs.current.has(outputId)) return;
    const canvas = programCanvasRef.current;
    if (!canvas) { setActionError('Program output is not ready.'); return; }
    startingOutputs.current.add(outputId);
    cancelledStartingOutputs.current.delete(outputId);
    outputsEverLive.current.delete(outputId);
    setReconnectCounts((counts) => {
      if (!(outputId in counts)) return counts;
      const next = { ...counts };
      delete next[outputId];
      return next;
    });
    dismissProblem(`${outputId}-output`);
    const connecting = { state: 'connecting' as const, outputId };
    outputStatusRef.current[outputId] = connecting;
    setOutputStatuses((previous) => ({ ...previous, [outputId]: connecting }));
    let streamId: string | null = null;
    let captureStream: MediaStream | null = null;
    try {
      const audioMixer = ensureMixer();
      await audioMixer.resume();
      if (params.isClosing?.()) { stopStreaming(outputId); return; }
      if (cancelledStartingOutputs.current.has(outputId)) return;
      const streamSettings = settings ?? buildStreamOutputSettings(project.output);
      const captureSettings = outputId === 'youtube' ? youtubeStreamSettings(streamSettings) : streamSettings;
      const captureTypes = CAPTURE_TYPES.filter((candidate) => MediaRecorder.isTypeSupported(candidate));
      const encoding = findProgramEncoder(captureSettings);
      if (!captureTypes.length && !await encoding) throw new Error('This system does not provide a supported WebM streaming encoder.');
      streamId = await startOutput();
      if (params.isClosing?.()) cancelledStartingOutputs.current.add(outputId);
      const latestOutputStatus = outputStatusRef.current[outputId];
      if (cancelledStartingOutputs.current.has(outputId) || latestOutputStatus?.state === 'error' || latestOutputStatus?.state === 'stopped') {
        await api.stopStreaming(streamId).catch(() => undefined);
        streamId = null;
        if (cancelledStartingOutputs.current.has(outputId) && mountedRef.current) {
          const stopped = { state: 'stopped' as const, outputId };
          outputStatusRef.current[outputId] = stopped;
          setOutputStatuses((previous) => ({ ...previous, [outputId]: stopped }));
        }
        return;
      }
      let frameRate = captureSettings.frameRate;
      if (outputId === 'youtube') {
        if (latestOutputStatus?.frameRate !== undefined) frameRate = latestOutputStatus.frameRate;
        else {
          const controller = new AbortController();
          frameRateWaits.current.set(outputId, controller);
          try { frameRate = await waitForOutputFrameRate(api, outputId, controller.signal); }
          finally { frameRateWaits.current.delete(outputId); }
        }
      }
      if (params.isClosing?.()) cancelledStartingOutputs.current.add(outputId);
      if (cancelledStartingOutputs.current.has(outputId)) {
        await api.stopStreaming(streamId).catch(() => undefined);
        streamId = null;
        return;
      }
      /** What broke here can start again without ending the stream: the host starts a new encoder and asks for a new capture. */
      const recover = (error: unknown) => {
        const active = streaming.current.get(outputId);
        if (!active || active.id !== streamId || active.ending || active.recovering) return;
        active.recovering = true;
        console.warn(`[Stream] Output "${outputId}" starts again: ${friendlyError(error)}`);
        void api.restartStreaming(active.id, active.captureGeneration, error instanceof MediaBacklogError).catch((failure: unknown) => {
          if (active.ending) return;
          active.failure = failure;
          const message = outputFailureMessage(outputId, failure, `${outputId === 'youtube' ? 'YouTube' : 'Stream'} output failed. Check the connection and try again.`);
          reportFailure(outputId, outputId === 'youtube' ? message : `Stream output failed: ${message}`);
          endActive.current(active);
        });
      };
      /** Null once the system cannot, or failed to, encode for the service directly. */
      let encoder = await encoding;
      // Only warnings reach the log, and this decides how much work a stream is for the computer.
      console.warn(`[Stream] Output "${outputId}" is encoded ${encoder ? `once, ${encoder.hardwareAcceleration === 'prefer-hardware' ? 'in hardware' : 'in software'}` : 'twice'}`);
      const openCapture = (): MediaStream => {
        const sound = audioMixer.destinationFor(project.output.streamAudioTrack).stream.getAudioTracks().map((track) => track.clone());
        if (encoder) return new MediaStream(sound);
        const video = createProgramVideoCapture(programCanvasRef.current ?? canvas, frameRate, 'stream', recover);
        return new MediaStream([...video.getVideoTracks(), ...sound]);
      };
      const createRecorder = (stream: MediaStream): ProgramRecorder => encoder
        ? createEncodedProgramRecorder(programCanvasRef.current ?? canvas, stream.getAudioTracks()[0] ?? null, { ...encoder, framerate: frameRate }, captureSettings.keyframeIntervalSeconds)
        : new MediaRecorder(stream, {
          mimeType: captureTypes[0], videoBitsPerSecond: streamSettings.videoBitrateKbps * CAPTURE_BITRATE_FACTOR * 1000, audioBitsPerSecond: streamSettings.audioBitrateKbps * 1000,
        });
      captureStream = openCapture();
      const recorder = createRecorder(captureStream);
      const createHealth = () => new ChunkHealthMonitor(() => performance.now(), { expectedIntervalMs: STREAM_TIMESLICE_MS });
      const active: ActiveStreaming = {
        id: streamId, outputId, broadcastId, wentLive: outputsEverLive.current.has(outputId), recorder, captureGeneration: 0, restartCapture: () => undefined, captureStream, startedAt: Date.now(), liveSince: null,
        writeQueue: new MediaChunkQueue(), recovering: false, ending: false, discardWrites: false, stopRequested: false, failure: null, health: createHealth(),
      };
      streaming.current.set(outputId, active);
      let overloadedAt = -Infinity;
      const captureKind = () => encoder ? 'encoded' : captureTypes[0];
      let usedKind = captureKind();
      const skipCaptureType = () => {
        if (encoder && captureTypes.length) encoder = null;
        else if (captureTypes.length > 1) captureTypes.shift();
      };
      const bindRecorder = (currentRecorder: ProgramRecorder, generation: number) => {
        const health = active.health;
        const queue = active.writeQueue;
        const encoded = encoder !== null;
        const breaks = (error: unknown) => {
          if (active.recorder !== currentRecorder) return;
          // It would most likely fail the same way again, unless it only had too much to do for once.
          const now = performance.now();
          if (!(error instanceof MediaBacklogError) || now - overloadedAt < OVERLOADED_AGAIN_MS) skipCaptureType();
          else overloadedAt = now;
          recover(error);
        };
        const silence = window.setTimeout(() => breaks(new Error('The capture delivers nothing.')), SILENT_CAPTURE_MS);
        currentRecorder.addEventListener('dataavailable', (event) => {
          const { data } = event as BlobEvent;
          if (data.size === 0 || active.recorder !== currentRecorder) return;
          window.clearTimeout(silence);
          const arrivedAt = performance.now();
          const accepted = queue.enqueue(data, async (chunk) => {
            if (active.discardWrites || active.recorder !== currentRecorder) return;
            const bytes = await chunk.arrayBuffer();
            if (!active.discardWrites && active.recorder === currentRecorder) await api.writeStreamingChunk(active.id, bytes, generation, encoded);
          }, (error) => {
            if (active.recorder === currentRecorder) recover(error);
          }, () => health.writeFinished(performance.now() - arrivedAt));
          if (accepted) health.chunkArrived();
        });
        currentRecorder.addEventListener('error', (event) => breaks((event as ErrorEvent).error ?? new Error('The capture failed.')));
        currentRecorder.addEventListener('stop', () => {
          window.clearTimeout(silence);
          if (active.recorder === currentRecorder) recover(new Error('The capture stopped by itself.'));
        });
      };
      active.restartCapture = (generation, settings, unreadable = false) => {
        if (!Number.isSafeInteger(generation) || generation <= active.captureGeneration || active.ending) return;
        const previous = { recorder: active.recorder, stream: active.captureStream };
        let stream: MediaStream | null = null;
        active.captureGeneration = generation;
        active.recovering = false;
        // The host may only now hear of a capture that has already been given up here.
        if (unreadable && usedKind === captureKind()) skipCaptureType();
        if (encoder && settings) encoder = { ...encoder, width: settings.width, height: settings.height, bitrate: settings.videoBitrateKbps * 1000 };
        // The computer may not have room for two encoders at once, and what is left in this one is no longer wanted.
        previous.recorder.abandon?.();
        try {
          stream = openCapture();
          const replacement = createRecorder(stream);
          usedKind = captureKind();
          active.captureStream = stream;
          active.recorder = replacement;
          active.writeQueue = new MediaChunkQueue();
          active.health = createHealth();
          bindRecorder(replacement, generation);
          replacement.start(STREAM_TIMESLICE_MS);
        } catch (error) {
          if (stream && stream !== active.captureStream) stopProgramCapture(stream);
          skipCaptureType();
          recover(error);
        }
        if (active.recorder === previous.recorder) return;
        // The old recorder's final chunks and stop event belong to the old stream.
        if (previous.recorder.state === 'recording') previous.recorder.stop();
        stopProgramCapture(previous.stream);
      };
      bindRecorder(recorder, 0);
      try { recorder.start(STREAM_TIMESLICE_MS); }
      catch (error) {
        skipCaptureType();
        recover(error);
      }
      setStreamingStartedAt((current) => current === null ? active.startedAt : Math.min(current, active.startedAt));
      setStreamDialogOpen(false);
    } catch (error) {
      if (captureStream) stopProgramCapture(captureStream);
      if (streaming.current.get(outputId)?.id === streamId) streaming.current.delete(outputId);
      if (streamId) await api.stopStreaming(streamId).catch(() => undefined);
      const failureMessage = outputFailureMessage(outputId, error, outputId === 'youtube'
        ? 'YouTube output could not start. Check the stream details and try again.'
        : 'Stream output could not start. Check the destination settings and try again.');
      // What just refused to start cannot be offered again.
      const over = broadcastId !== '' && saysItEnded(failureMessage);
      if (over) forgetBroadcast(broadcastId);
      if (cancelledStartingOutputs.current.has(outputId)) {
        if (mountedRef.current) {
          const stopped = { state: 'stopped' as const, outputId };
          outputStatusRef.current[outputId] = stopped;
          setOutputStatuses((previous) => ({ ...previous, [outputId]: stopped }));
        }
        return;
      }
      const failed = { state: 'error' as const, outputId, message: failureMessage };
      outputStatusRef.current[outputId] = failed;
      if (mountedRef.current) {
        setOutputStatuses((previous) => ({ ...previous, [outputId]: failed }));
        reportFailure(outputId, outputId === 'youtube' ? failureMessage : `Could not start streaming: ${failureMessage}`, over ? null : undefined);
      }
    } finally {
      startingOutputs.current.delete(outputId);
      cancelledStartingOutputs.current.delete(outputId);
    }
  };

  const startStreaming = (destination: string, settings: StreamOutputSettings, outputId = 'primary') => {
    const outputSettings = outputId === 'youtube' ? youtubeStreamSettings(settings) : settings;
    return startPreparedStreaming(() => api.startStreaming(destination, outputSettings, outputId), outputId, outputSettings);
  };

  const stopStreaming = (outputId?: string) => {
    const starting = outputId ? [outputId] : [...startingOutputs.current];
    for (const id of starting) {
      if (!startingOutputs.current.has(id)) continue;
      if (!cancelledStartingOutputs.current.has(id) && (id === 'youtube' || id === 'zoom')) {
        // A connecting provider has no session ID yet. Retire that request
        // before it can bind an ingest or initialize the SDK.
        void api.cancelStreamStart(id).catch(() => undefined);
      }
      cancelledStartingOutputs.current.add(id);
      frameRateWaits.current.get(id)?.abort();
      const stopped = { state: 'stopped' as const, outputId: id };
      outputStatusRef.current[id] = stopped;
      setOutputStatuses((previous) => ({ ...previous, [id]: stopped }));
    }
    const activeOutputs = outputId
      ? [streaming.current.get(outputId)].filter((active): active is ActiveStreaming => active !== undefined)
      : [...streaming.current.values()];
    for (const active of activeOutputs) {
      active.stopRequested = true;
      const stopped = { state: 'stopped' as const, outputId: active.outputId };
      outputStatusRef.current[active.outputId] = stopped;
      setOutputStatuses((previous) => ({ ...previous, [active.outputId]: stopped }));
      if (endsForGood(active)) forgetBroadcast(active.broadcastId);
      endActive.current(active);
    }
    if ((!outputId || outputId === 'zoom') && zoomStreaming.current) {
      disposeZoomStreaming(zoomStreaming.current, true);
      const stopped = { state: 'stopped' as const, outputId: 'zoom' };
      outputStatusRef.current.zoom = stopped;
      setOutputStatuses((previous) => ({ ...previous, zoom: stopped }));
    }
  };

  const goLiveForService = (service: StreamServiceId | 'zoom') => {
    if (params.isClosing?.()) return;
    if (params.hasProviderOperations?.()) {
      setActionError('Finish connecting or creating destinations before starting.');
      return;
    }
    if (!project) return;
    if (service === 'zoom') {
      if (!streamServiceSettings.zoom.selectedMeetingId) {
        setActionError('Select a Zoom meeting before starting the Zoom output.');
        return;
      }
      void startZoomStreaming(streamServiceSettings.zoom.selectedMeetingId, buildStreamOutputSettings(project.output));
      return;
    }
    const settings = updateStreamServiceSettings(streamServiceSettings, { service });
    const outputSettings = buildStreamOutputSettings(project.output);
    if (service === 'youtube' && settings.youtube.broadcastId) {
      void startPreparedStreaming(() => api.startYouTubeStreaming(settings.youtube.broadcastId, outputSettings), 'youtube', outputSettings, settings.youtube.broadcastId);
      return;
    }
    const destination = resolveStreamDestination(settings);
    if (!destination) {
      setActionError(validateStreamServiceSettings(settings) ?? 'Enter a valid stream destination.');
      return;
    }
    void startStreaming(destination, outputSettings, service);
  };

  const goLive = () => goLiveForService(streamServiceSettings.service);
  const openStreamDialog = () => {
    // A server saved by an earlier version stays saved, but the dialog no longer offers it.
    setStreamServiceSettings((current) => current.service === 'custom' ? updateStreamServiceSettings(current, { service: 'youtube' }) : current);
    setStreamDialogOpen(true);
  };

  const isOutputActive = (outputId: string) => streaming.current.has(outputId) || startingOutputs.current.has(outputId) || (outputId === 'zoom' && zoomStreaming.current !== null);

  retryOutput.current = (outputId) => {
    if (!mayControl()) return;
    if (isOutputActive(outputId)) { setActionError('The last stream is still ending. Retry in a moment.'); return; }
    goLiveForService(outputId as StreamServiceId | 'zoom');
  };

  const mayChangeAccount = useRef<(provider: 'youtube' | 'zoom') => boolean>(() => true);
  mayChangeAccount.current = (provider) => {
    if (!mayControl()) return false;
    if (!isOutputActive(provider)) return true;
    setActionError(`Stop the ${provider === 'youtube' ? 'YouTube' : 'Zoom'} output before changing its account.`);
    return false;
  };
  useEffect(() => {
    const { youtube, zoom } = providerSessions(api);
    youtube.mayChange = () => mayChangeAccount.current('youtube');
    zoom.mayChange = () => mayChangeAccount.current('zoom');
  }, [api]);

  /** Starts every selected provider destination that is not already running; a running one is never restarted. */
  const startSelectedDestinations = () => {
    if (!project) return;

    const { broadcastId } = streamServiceSettings.youtube;
    const { selectedMeetingId } = streamServiceSettings.zoom;
    if (!broadcastId && !selectedMeetingId) {
      if (!streaming.current.size && zoomStreaming.current === null && !startingOutputs.current.size) openStreamDialog();
      return;
    }

    const outputSettings = buildStreamOutputSettings(project.output);
    const starts: Promise<void>[] = [];
    if (broadcastId && !isOutputActive('youtube')) {
      starts.push(startPreparedStreaming(
        () => api.startYouTubeStreaming(broadcastId, outputSettings),
        'youtube',
        outputSettings,
        broadcastId,
      ));
    }
    if (selectedMeetingId && !isOutputActive('zoom')) {
      starts.push(startZoomStreaming(selectedMeetingId, outputSettings));
    }
    void Promise.all(starts);
  };

  const streamServiceLabel = getStreamService(streamServiceSettings.service).label;
  const streamStatus = aggregateOutputStatuses(outputStatuses);
  const reconnectCount = Object.values(reconnectCounts).reduce((total, count) => total + count, 0);
  const streamHealth = useStreamHealth(streaming, streamingStartedAt !== null);

  return {
    streamingStartedAt, streamStatus, troubledOutput: outputInTrouble(outputStatuses), streamSettingsSaveError, outputStatuses, activeOutputIds: [...new Set([...streaming.current.keys(), ...(zoomStreaming.current ? ['zoom'] : []), ...startingOutputs.current])],
    outputStartedAt: Object.fromEntries([
      ...[...streaming.current.values()].flatMap(({ outputId, liveSince }) => liveSince === null ? [] : [[outputId, liveSince]]),
      ...(zoomStreaming.current?.started ? [['zoom', zoomStreaming.current.startedAt]] : []),
    ]), reconnectCount, streamHealth,
    streamDialogOpen, setStreamDialogOpen, openStreamDialog,
    streamServiceSettings, streamServiceSettingsLoaded, retryStreamServiceSettings: loadFailed ? retryLoad : null,
    setStreamServiceSettings, streamServiceLabel, registerSettingsCommit, flushSettings,
    cancelPendingStarts: () => { for (const id of startingOutputs.current) stopStreaming(id); },
    startStreaming, startPreparedStreaming, stopStreaming, goLive, goLiveForService, startSelectedDestinations,
    isActive: () => streaming.current.size > 0 || zoomStreaming.current !== null || startingOutputs.current.size > 0,
    isOutputActive,
  };
}
