import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { getStreamService, resolveStreamDestination, validateStreamServiceSettings, createDefaultStreamServiceSettings, type StreamAPI, type StreamOutputSettings, type StreamProject, type StreamRuntimeStatus, type StreamServiceSettings } from '@lumacast/stream-model';
import type { StreamServiceId } from '@lumacast/stream-model';
import type { AudioMixerEngine } from '../../audio/audio-mixer';
import { buildStreamOutputSettings, aggregateOutputStatuses, outputFailureMessage, visibleOutputStatus } from './output-status';
import { useZoomOutput, type ActiveZoomStreaming } from './zoom-output';
import { friendlyError, ipcErrorMessage } from '../../shared/friendly-error';
import { ChunkHealthMonitor } from './chunk-health';
import { useStreamHealth, type StreamHealth } from './use-stream-health';

interface ActiveStreaming {
  id: string;
  outputId: string;
  recorder: MediaRecorder;
  captureStream: MediaStream;
  startedAt: number;
  writeQueue: Promise<void>;
  failure: unknown;
  health: ChunkHealthMonitor;
}

export interface UseStreamingParams {
  api: StreamAPI;
  project: StreamProject | null;
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  ensureMixer: () => AudioMixerEngine;
  setActionError: (message: string) => void;
  /**
   * Whether an output's failure is already shown by the app (for example on that channel's card), so the global
   * action notification is skipped for it. Default: every failure is also raised through `setActionError`.
   */
  suppressOutputErrorNotification?: (outputId: string) => boolean;
}

export interface UseStreamingResult {
  streamingStartedAt: number | null;
  streamStatus: StreamRuntimeStatus;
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
  setStreamServiceSettings: Dispatch<SetStateAction<StreamServiceSettings>>;
  streamServiceLabel: string;
  startStreaming: (destination: string, settings: StreamOutputSettings, outputId?: string) => Promise<void>;
  startPreparedStreaming: (startOutput: () => Promise<string>, outputId: string, settings?: StreamOutputSettings) => Promise<void>;
  stopStreaming: (outputId?: string) => void;
  goLive: () => void;
  goLiveForService: (service: StreamServiceId | 'zoom') => void;
  startSelectedDestinations: () => void;
  /** Whether a stream is currently connecting or live — feeds `useWorkspace`'s collection/profile-switch gate. */
  isActive: () => boolean;
  /** Whether this one output is starting, connecting or live. Selection locks apply per output, never to the others. */
  isOutputActive: (outputId: string) => boolean;
}

/** Live streaming: destination/key settings (loaded from and saved to the stream-settings store), start/stop, and connection status. Mirrors the former inline App.tsx implementation exactly. */
export function useStreaming(params: UseStreamingParams): UseStreamingResult {
  const { api, project, programCanvasRef, ensureMixer, setActionError, suppressOutputErrorNotification } = params;
  const suppressRef = useRef(suppressOutputErrorNotification);
  suppressRef.current = suppressOutputErrorNotification;
  const reportFailure = useCallback((outputId: string, message: string) => {
    if (suppressRef.current?.(outputId)) return;
    setActionError(message);
  }, [setActionError]);

  const [streamingStartedAt, setStreamingStartedAt] = useState<number | null>(null);
  const [outputStatuses, setOutputStatuses] = useState<Record<string, StreamRuntimeStatus>>({});
  const [streamSettingsSaveError, setStreamSettingsSaveError] = useState<string | null>(null);
  const [reconnectCounts, setReconnectCounts] = useState<Record<string, number>>({});
  const [streamDialogOpen, setStreamDialogOpen] = useState(false);
  const [streamServiceSettings, setStreamServiceSettings] = useState<StreamServiceSettings>(createDefaultStreamServiceSettings);

  const streaming = useRef(new Map<string, ActiveStreaming>());
  const zoomStreaming = useRef<ActiveZoomStreaming | null>(null);
  const startingOutputs = useRef(new Set<string>());
  const cancelledStartingOutputs = useRef(new Set<string>());
  const outputStatusRef = useRef<Record<string, StreamRuntimeStatus>>({});
  const outputsEverLive = useRef(new Set<string>());
  const mountedRef = useRef(true);

  // Guards the debounced save effect below from firing before the load below
  // resolves: `streamServiceSettings` starts out holding client-side defaults,
  // and without this, the save effect's 600ms timer could write those defaults
  // over the real stored settings if it fires before the load settles.
  const streamServiceSettingsLoadedRef = useRef(false);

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
  }, { project, programCanvasRef, ensureMixer, setStreamDialogOpen });


  useEffect(() => {
    let active = true;
    void api.loadStreamServiceSettings().then((settings) => {
      if (active) setStreamServiceSettings(settings);
    }).catch((error) => {
      if (active) setActionError(`Stream service settings could not be loaded: ${friendlyError(error)}`);
    }).finally(() => {
      if (active) streamServiceSettingsLoadedRef.current = true;
    });
    return () => { active = false; };
  }, [api, setActionError]);

  useEffect(() => {
    if (!streamServiceSettingsLoadedRef.current) return;
    const timer = window.setTimeout(() => {
      void api.saveStreamServiceSettings(streamServiceSettings)
        .then(() => setStreamSettingsSaveError(null))
        .catch((error) => setStreamSettingsSaveError(ipcErrorMessage(error)));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [api, streamServiceSettings]);

  useEffect(() => api.onStreamStatus((status) => {
    const outputId = status.outputId ?? 'primary';
    const visibleStatus = visibleOutputStatus(status, outputId);
    const previousState = outputStatusRef.current[outputId]?.state ?? 'stopped';
    outputStatusRef.current[outputId] = visibleStatus;
    setOutputStatuses((previous) => ({ ...previous, [outputId]: visibleStatus }));
    if (visibleStatus.state === 'live') {
      // Count reconnects independently so one destination cannot affect another.
      if (previousState === 'connecting' && outputsEverLive.current.has(outputId)) {
        setReconnectCounts((counts) => ({ ...counts, [outputId]: (counts[outputId] ?? 0) + 1 }));
      }
      outputsEverLive.current.add(outputId);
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
      if (visibleStatus.message) reportFailure(outputId, visibleStatus.message);
      if (outputId === 'zoom' && zoomStreaming.current) zoomActions.current.disposeActive(false);
      else {
        const active = streaming.current.get(outputId);
        if (active?.recorder.state === 'recording') active.recorder.stop();
      }
    } else if (visibleStatus.state === 'live' && outputId === 'zoom') {
      zoomActions.current.startActiveMedia();
    } else if (visibleStatus.state === 'stopped' && outputId === 'zoom') {
      zoomActions.current.disposeActive(false);
    }
  }), [api, setActionError, reportFailure, zoomActions]);

  useEffect(() => {
    mountedRef.current = true;
    // These collections are mutated in place and never reassigned.
    const starting = startingOutputs.current;
    const cancelledStarting = cancelledStartingOutputs.current;
    const activeStreams = streaming.current;
    const disposeZoom = () => zoomActions.current.disposeActive(true);
    return () => {
      mountedRef.current = false;
      for (const outputId of starting) cancelledStarting.add(outputId);
      for (const active of activeStreams.values()) {
        if (active.recorder.state === 'recording') active.recorder.stop();
        else void api.stopStreaming(active.id).catch(() => undefined);
      }
      disposeZoom();
    };
  }, [api, zoomActions]);

  const startPreparedStreaming = async (startOutput: () => Promise<string>, outputId: string, settings?: StreamOutputSettings) => {
    if (!project || streaming.current.has(outputId) || startingOutputs.current.has(outputId)) return;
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
    setActionError('');
    const connecting = { state: 'connecting' as const, outputId };
    outputStatusRef.current[outputId] = connecting;
    setOutputStatuses((previous) => ({ ...previous, [outputId]: connecting }));
    let streamId: string | null = null;
    let captureStream: MediaStream | null = null;
    try {
      const audioMixer = ensureMixer();
      await audioMixer.resume();
      if (cancelledStartingOutputs.current.has(outputId)) return;
      const videoStream = canvas.captureStream(project.output.frameRate);
      captureStream = new MediaStream([...videoStream.getVideoTracks(), ...audioMixer.destinationFor(project.output.streamAudioTrack).stream.getAudioTracks().map((track) => track.clone())]);
      const mimeType = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((candidate) => MediaRecorder.isTypeSupported(candidate));
      if (!mimeType) throw new Error('This system does not provide a supported WebM streaming encoder.');
      const streamSettings = settings ?? buildStreamOutputSettings(project.output);
      if (cancelledStartingOutputs.current.has(outputId)) {
        captureStream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamId = await startOutput();
      const latestOutputStatus = outputStatusRef.current[outputId];
      if (cancelledStartingOutputs.current.has(outputId) || latestOutputStatus?.state === 'error' || latestOutputStatus?.state === 'stopped') {
        await api.stopStreaming(streamId).catch(() => undefined);
        streamId = null;
        captureStream.getTracks().forEach((track) => track.stop());
        if (cancelledStartingOutputs.current.has(outputId) && mountedRef.current) {
          const stopped = { state: 'stopped' as const, outputId };
          outputStatusRef.current[outputId] = stopped;
          setOutputStatuses((previous) => ({ ...previous, [outputId]: stopped }));
        }
        return;
      }
      const recorder = new MediaRecorder(captureStream, { mimeType, videoBitsPerSecond: streamSettings.videoBitrateKbps * 1000, audioBitsPerSecond: streamSettings.audioBitrateKbps * 1000 });
      const active: ActiveStreaming = { id: streamId, outputId, recorder, captureStream, startedAt: Date.now(), writeQueue: Promise.resolve(), failure: null, health: new ChunkHealthMonitor(() => performance.now()) };
      streaming.current.set(outputId, active);
      recorder.addEventListener('dataavailable', (event) => {
        if (event.data.size === 0) return;
        active.health.chunkArrived();
        active.writeQueue = active.writeQueue.then(async () => {
          const writeStartedAt = performance.now();
          try {
            await api.writeStreamingChunk(active.id, await event.data.arrayBuffer());
          } finally {
            active.health.writeFinished(performance.now() - writeStartedAt);
          }
        }).catch((error) => {
          active.failure = error;
          const message = outputFailureMessage(outputId, error, `${outputId === 'youtube' ? 'YouTube' : 'Stream'} output failed. Check the connection and try again.`);
          reportFailure(outputId, `Stream output failed: ${message}`);
          if (recorder.state === 'recording') recorder.stop();
        });
      });
      recorder.addEventListener('stop', () => {
        void (async () => {
          try {
            await active.writeQueue;
            await api.stopStreaming(active.id);
          } catch (error) {
            const message = outputFailureMessage(outputId, active.failure ?? error, `${outputId === 'youtube' ? 'YouTube' : 'Stream'} output could not stop cleanly. Try again.`);
            reportFailure(outputId, `Stream could not stop cleanly: ${message}`);
          } finally {
            active.captureStream.getTracks().forEach((track) => track.stop());
            if (streaming.current.get(outputId) === active) streaming.current.delete(outputId);
            refreshStreamingStartedAt();
          }
        })();
      }, { once: true });
      recorder.start(1000);
      setStreamingStartedAt((current) => current === null ? active.startedAt : Math.min(current, active.startedAt));
      setStreamDialogOpen(false);
    } catch (error) {
      captureStream?.getTracks().forEach((track) => track.stop());
      if (streamId) await api.stopStreaming(streamId).catch(() => undefined);
      if (cancelledStartingOutputs.current.has(outputId)) {
        if (mountedRef.current) {
          const stopped = { state: 'stopped' as const, outputId };
          outputStatusRef.current[outputId] = stopped;
          setOutputStatuses((previous) => ({ ...previous, [outputId]: stopped }));
        }
        return;
      }
      const failureMessage = outputFailureMessage(outputId, error, outputId === 'youtube'
        ? 'YouTube output could not start. Check the stream details and try again.'
        : 'Stream output could not start. Check the destination settings and try again.');
      const failed = { state: 'error' as const, outputId, message: failureMessage };
      outputStatusRef.current[outputId] = failed;
      if (mountedRef.current) {
        setOutputStatuses((previous) => ({ ...previous, [outputId]: failed }));
        reportFailure(outputId, outputId === 'youtube' ? `Could not start YouTube output: ${failureMessage}` : `Could not start streaming: ${failureMessage}`);
      }
    } finally {
      startingOutputs.current.delete(outputId);
      cancelledStartingOutputs.current.delete(outputId);
    }
  };

  const startStreaming = (destination: string, settings: StreamOutputSettings, outputId = 'primary') =>
    startPreparedStreaming(() => api.startStreaming(destination, settings, outputId), outputId, settings);

  const stopStreaming = (outputId?: string) => {
    const starting = outputId ? [outputId] : [...startingOutputs.current];
    for (const id of starting) {
      if (!startingOutputs.current.has(id)) continue;
      cancelledStartingOutputs.current.add(id);
      const stopped = { state: 'stopped' as const, outputId: id };
      outputStatusRef.current[id] = stopped;
      setOutputStatuses((previous) => ({ ...previous, [id]: stopped }));
    }
    const activeOutputs = outputId
      ? [streaming.current.get(outputId)].filter((active): active is ActiveStreaming => active !== undefined)
      : [...streaming.current.values()];
    for (const active of activeOutputs) {
      if (active.recorder.state === 'recording') active.recorder.stop();
    }
    if ((!outputId || outputId === 'zoom') && zoomStreaming.current) {
      disposeZoomStreaming(zoomStreaming.current, true);
      const stopped = { state: 'stopped' as const, outputId: 'zoom' };
      outputStatusRef.current.zoom = stopped;
      setOutputStatuses((previous) => ({ ...previous, zoom: stopped }));
    }
  };

  const goLiveForService = (service: StreamServiceId | 'zoom') => {
    if (!project) return;
    if (service === 'zoom') {
      if (!streamServiceSettings.zoom.selectedMeetingId) {
        setActionError('Select a Zoom meeting before starting the Zoom output.');
        return;
      }
      void startZoomStreaming(streamServiceSettings.zoom.selectedMeetingId, buildStreamOutputSettings(project.output));
      return;
    }
    const settings = { ...streamServiceSettings, service };
    const outputSettings = buildStreamOutputSettings(project.output);
    if (service === 'youtube' && settings.youtube.broadcastId) {
      void startPreparedStreaming(() => api.startYouTubeStreaming(settings.youtube.broadcastId, outputSettings), 'youtube', outputSettings);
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
  const openStreamDialog = () => setStreamDialogOpen(true);

  const isOutputActive = (outputId: string) => streaming.current.has(outputId) || startingOutputs.current.has(outputId) || (outputId === 'zoom' && zoomStreaming.current !== null);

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
    streamingStartedAt, streamStatus, streamSettingsSaveError, outputStatuses, activeOutputIds: [...new Set([...streaming.current.keys(), ...(zoomStreaming.current ? ['zoom'] : []), ...startingOutputs.current])],
    outputStartedAt: Object.fromEntries([
      ...[...streaming.current.values()].map((active) => [active.outputId, active.startedAt]),
      ...(zoomStreaming.current?.started ? [['zoom', zoomStreaming.current.startedAt]] : []),
    ]), reconnectCount, streamHealth,
    streamDialogOpen, setStreamDialogOpen, openStreamDialog,
    streamServiceSettings, setStreamServiceSettings, streamServiceLabel,
    startStreaming, startPreparedStreaming, stopStreaming, goLive, goLiveForService, startSelectedDestinations,
    isActive: () => streaming.current.size > 0 || zoomStreaming.current !== null || startingOutputs.current.size > 0,
    isOutputActive,
  };
}
