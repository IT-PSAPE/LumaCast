import { VideoFrameClock } from '../../output/video-frame-clock';
import { useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { AudioMixerEngine } from '../../audio/audio-mixer';
import zoomAudioProcessorUrl from '../../audio/zoom-audio-processor.js?url';
import type { StreamAPI, StreamOutputSettings, StreamProject, StreamRuntimeStatus } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { providerErrorMessage } from '../../shared/provider-error';
import { discardZoomMediaPort, postZoomMediaMessage, waitForZoomMediaPort } from './zoom-media-port';
import { ZoomVideoConverter } from './zoom-video-converter';

const VIDEO_ACK_TIMEOUT_MS = 5_000;

export interface ActiveZoomStreaming {
  id: string;
  port: MessagePort;
  canvas: HTMLCanvasElement;
  audioTrack: MediaStreamTrack;
  mixer: AudioMixerEngine;
  settings: StreamOutputSettings;
  startedAt: number;
  started: boolean;
  startingMedia: boolean;
  stopped: boolean;
  framePending: boolean;
  animationFrame: number | null;
  videoAckTimeout: number | null;
  videoClock: VideoFrameClock;
  videoConverter: ZoomVideoConverter;
  droppedVideoFrames: number;
  reportedDroppedVideoFrames: number;
  lastVideoStatsAt: number;
  audioSource: MediaStreamAudioSourceNode | null;
  audioNode: AudioWorkletNode | null;
}

/** Bookkeeping `useStreaming` owns and every output pipeline (WebM streams, Zoom) reads and updates. */
export interface OutputTracking {
  api: StreamAPI;
  mountedRef: RefObject<boolean>;
  startingOutputs: RefObject<Set<string>>;
  cancelledStartingOutputs: RefObject<Set<string>>;
  outputsEverLive: RefObject<Set<string>>;
  outputStatusRef: RefObject<Record<string, StreamRuntimeStatus>>;
  setOutputStatuses: Dispatch<SetStateAction<Record<string, StreamRuntimeStatus>>>;
  setReconnectCounts: Dispatch<SetStateAction<Record<string, number>>>;
  refreshStreamingStartedAt: () => void;
  setActionError: (message: string) => void;
  /** Raises a Zoom failure to the app; the app may skip it when the Zoom card already shows it. */
  reportFailure: (outputId: string, message: string) => void;
  /** The active Zoom session, shared so `refreshStreamingStartedAt` can see it. */
  zoomStreaming: RefObject<ActiveZoomStreaming | null>;
}

export interface ZoomOutputParams {
  isClosing?: () => boolean;
  project: StreamProject | null;
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  ensureMixer: () => AudioMixerEngine;
  setStreamDialogOpen: (open: boolean) => void;
}

/** The Zoom output pipeline: canvas frames and mixer audio over a MessagePort to the main-process Zoom SDK session. */
export function useZoomOutput(tracking: OutputTracking, params: ZoomOutputParams) {
  const { api, mountedRef, startingOutputs, cancelledStartingOutputs, outputsEverLive, outputStatusRef, setOutputStatuses, setReconnectCounts, refreshStreamingStartedAt, setActionError, reportFailure, zoomStreaming } = tracking;
  const { project, programCanvasRef, ensureMixer, setStreamDialogOpen } = params;
  const startZoomMediaRef = useRef<(active: ActiveZoomStreaming) => void>(() => undefined);

  const disposeZoomStreaming = (active: ActiveZoomStreaming, stopMainSession: boolean) => {
    if (active.stopped) return;
    active.stopped = true;
    if (zoomStreaming.current === active) zoomStreaming.current = null;
    if (active.animationFrame !== null) cancelAnimationFrame(active.animationFrame);
    active.animationFrame = null;
    if (active.videoAckTimeout !== null) window.clearTimeout(active.videoAckTimeout);
    active.videoAckTimeout = null;
    active.videoConverter.close();
    active.port.onmessage = null;
    active.port.close();
    active.audioNode?.port.close();
    active.audioNode?.disconnect();
    active.audioSource?.disconnect();
    active.audioTrack.stop();
    if (stopMainSession) void api.stopZoomStreaming(active.id).catch(() => undefined);
    if (mountedRef.current) refreshStreamingStartedAt();
  };

  // Effects below must keep their lifetime (status listener, unmount cleanup) while always calling the newest closure.
  const disposeZoomStreamingRef = useRef(disposeZoomStreaming);
  disposeZoomStreamingRef.current = disposeZoomStreaming;

  const failZoomStreaming = (active: ActiveZoomStreaming, message: string) => {
    if (active.stopped) return;
    const safeMessage = providerErrorMessage('Zoom', message, 'Zoom output failed. Check the meeting and output settings, then try again.');
    const failed = { state: 'error' as const, outputId: 'zoom', message: safeMessage };
    outputStatusRef.current.zoom = failed;
    setOutputStatuses((previous) => ({ ...previous, zoom: failed }));
    reportFailure('zoom', `Zoom output failed: ${safeMessage}`);
    disposeZoomStreaming(active, true);
  };

  const scheduleZoomVideoFrame = (active: ActiveZoomStreaming) => {
    if (!active.started || active.stopped || active.framePending || active.animationFrame !== null) return;
    active.animationFrame = requestAnimationFrame((timestamp) => {
      active.animationFrame = null;
      const missed = active.videoClock.advance(timestamp);
      if (missed === null) { scheduleZoomVideoFrame(active); return; }
      active.droppedVideoFrames += missed;
      if (timestamp - active.lastVideoStatsAt >= 1_000 && active.droppedVideoFrames !== active.reportedDroppedVideoFrames) {
        const status = outputStatusRef.current.zoom;
        if (status?.state === 'live') {
          const updated = { ...status, droppedFrames: active.droppedVideoFrames };
          outputStatusRef.current.zoom = updated;
          setOutputStatuses((previous) => ({ ...previous, zoom: updated }));
          active.reportedDroppedVideoFrames = active.droppedVideoFrames;
          active.lastVideoStatsAt = timestamp;
        }
      }
      active.framePending = true;
      active.videoAckTimeout = window.setTimeout(() => failZoomStreaming(active, 'Zoom video output stopped responding. Start the output again.'), VIDEO_ACK_TIMEOUT_MS);
      void (async () => {
        const canvas = active.canvas;
        const Frame = globalThis.VideoFrame;
        if (!Frame) throw new Error('This version of Chromium does not provide WebCodecs video frames for Zoom streaming.');
        if (canvas.width !== active.settings.width || canvas.height !== active.settings.height) {
          throw new Error('The program canvas size must match the Zoom output size.');
        }
        const frame = new Frame(canvas, { timestamp: Math.round(performance.now() * 1000) });
        try {
          const width = active.settings.width;
          const height = active.settings.height;
          const compact = await active.videoConverter.convert(frame, width, height);
          if (active.stopped) return;
          postZoomMediaMessage(active.port, { type: 'video', data: compact, width, height });
        } finally { frame.close(); }
      })().catch((error) => failZoomStreaming(active, `Zoom video output failed: ${friendlyError(error)}`));
    });
  };

  const startZoomMedia = async (active: ActiveZoomStreaming) => {
    if (active.started || active.startingMedia || active.stopped) return;
    active.startingMedia = true;
    try {
      if (active.mixer.context.sampleRate !== 48_000) throw new Error('Zoom audio requires a 48 kHz audio context.');
      await active.mixer.context.audioWorklet.addModule(zoomAudioProcessorUrl);
      if (active.stopped || zoomStreaming.current !== active) return;
      const audioStream = new MediaStream([active.audioTrack]);
      const source = active.mixer.context.createMediaStreamSource(audioStream);
      const audioNode = new AudioWorkletNode(active.mixer.context, 'lumastream-zoom-pcm16', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
      });
      active.audioSource = source;
      active.audioNode = audioNode;
      audioNode.port.onmessage = (event: MessageEvent) => {
        if (active.stopped || !event.data || event.data.type !== 'audio' || !(event.data.data instanceof ArrayBuffer)) return;
        try { postZoomMediaMessage(active.port, event.data); }
        catch (error) { failZoomStreaming(active, `Zoom audio output failed: ${friendlyError(error)}`); }
      };
      active.port.onmessage = (event: MessageEvent) => {
        if (event.data?.type !== 'ack') return;
        if (event.data.media === 'video') {
          if (active.videoAckTimeout !== null) window.clearTimeout(active.videoAckTimeout);
          active.videoAckTimeout = null;
          active.framePending = false;
          scheduleZoomVideoFrame(active);
        } else if (event.data.media === 'audio') {
          audioNode.port.postMessage({ type: 'ack' });
        }
      };
      active.port.start();
      source.connect(audioNode);
      // A connected, silent output keeps the worklet scheduled by Chromium.
      audioNode.connect(active.mixer.context.destination);
      active.started = true;
      active.startedAt = Date.now();
      refreshStreamingStartedAt();
      scheduleZoomVideoFrame(active);
    } catch (error) {
      failZoomStreaming(active, `Zoom media could not start: ${friendlyError(error)}`);
    } finally {
      active.startingMedia = false;
    }
  };
  startZoomMediaRef.current = (active) => { void startZoomMedia(active); };

  const startZoomStreaming = async (meetingId: string, settings: StreamOutputSettings) => {
    const outputId = 'zoom';
    if (params.isClosing?.() || !project || zoomStreaming.current || startingOutputs.current.has(outputId)) return;
    if (api.platform === 'linux') {
      setActionError('Zoom output is supported on Windows and macOS only.');
      return;
    }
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
    const connecting = { state: 'connecting' as const, outputId, message: 'Connecting to Zoom.' };
    outputStatusRef.current[outputId] = connecting;
    setOutputStatuses((previous) => ({ ...previous, [outputId]: connecting }));
    let audioTrack: MediaStreamTrack | null = null;
    let mediaPort: MessagePort | null = null;
    let id: string | null = null;
    const releaseStartingSession = async () => {
      if (id) discardZoomMediaPort(id);
      mediaPort?.close();
      mediaPort = null;
      audioTrack?.stop();
      audioTrack = null;
      if (id) await api.stopZoomStreaming(id).catch(() => undefined);
      if (cancelledStartingOutputs.current.has(outputId) && mountedRef.current) {
        const stopped = { state: 'stopped' as const, outputId };
        outputStatusRef.current[outputId] = stopped;
        setOutputStatuses((previous) => ({ ...previous, [outputId]: stopped }));
      }
    };
    const startIsTerminal = () => {
      const status = outputStatusRef.current[outputId]?.state;
      if (params.isClosing?.()) cancelledStartingOutputs.current.add(outputId);
      return cancelledStartingOutputs.current.has(outputId) || status === 'error' || status === 'stopped';
    };
    try {
      const mixer = ensureMixer();
      await mixer.resume();
      if (startIsTerminal()) { await releaseStartingSession(); return; }
      const sourceTrack = mixer.destinationFor(project.output.streamAudioTrack).stream.getAudioTracks()[0];
      if (!sourceTrack) throw new Error('The selected Zoom audio track is not available.');
      audioTrack = sourceTrack.clone();
      id = await api.startZoomStreaming(meetingId, settings);
      if (startIsTerminal()) {
        await releaseStartingSession();
        return;
      }
      mediaPort = await waitForZoomMediaPort(id);
      // A terminal SDK event can arrive while the media port is in transit.
      if (startIsTerminal()) {
        await releaseStartingSession();
        return;
      }
      const active: ActiveZoomStreaming = {
        id,
        port: mediaPort,
        canvas,
        audioTrack,
        mixer,
        settings: { ...settings },
        startedAt: Date.now(),
        started: false,
        startingMedia: false,
        stopped: false,
        framePending: false,
        animationFrame: null,
        videoAckTimeout: null,
        videoClock: new VideoFrameClock(settings.frameRate),
        videoConverter: new ZoomVideoConverter(),
        droppedVideoFrames: 0,
        reportedDroppedVideoFrames: 0,
        lastVideoStatsAt: 0,
        audioSource: null,
        audioNode: null,
      };
      zoomStreaming.current = active;
      mediaPort = null;
      audioTrack = null;
      const currentStatus = outputStatusRef.current[outputId];
      if (currentStatus?.state === 'live') startZoomMediaRef.current(active);
      setStreamDialogOpen(false);
    } catch (error) {
      const terminal = startIsTerminal();
      await releaseStartingSession();
      if (terminal || cancelledStartingOutputs.current.has(outputId)) return;
      const failureMessage = providerErrorMessage('Zoom', error, 'Zoom output could not start. Check the meeting and output settings, then try again.');
      const failed = { state: 'error' as const, outputId, message: failureMessage };
      outputStatusRef.current[outputId] = failed;
      if (mountedRef.current) {
        setOutputStatuses((previous) => ({ ...previous, [outputId]: failed }));
        reportFailure('zoom', `Could not start Zoom output: ${failureMessage}`);
      }
    } finally {
      startingOutputs.current.delete(outputId);
      cancelledStartingOutputs.current.delete(outputId);
    }
  };

  /** Stable handles for effects that must outlive a render but always call the newest closure. */
  const actions = useRef({
    disposeActive: (_stopMainSession: boolean) => undefined as void,
    startActiveMedia: () => undefined as void,
  });
  actions.current = {
    disposeActive: (stopMainSession) => { if (zoomStreaming.current) disposeZoomStreaming(zoomStreaming.current, stopMainSession); },
    startActiveMedia: () => { if (zoomStreaming.current) startZoomMediaRef.current(zoomStreaming.current); },
  };

  return { disposeZoomStreaming, actions, startZoomStreaming };
}
