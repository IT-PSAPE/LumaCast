import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { AudioMixerEngine } from '../../audio/audio-mixer';
import type { AudioTrack, RecordingTrackId, StreamAPI, StreamProject } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { dismissProblem, showProblem } from '../../shared/problem';
import type { RecordingEvent } from '../../shared/recording-event';
import { announceSaved, savedRecordingActions } from '../../shared/saved-recording';
import { WebmReplayBuffer } from './webm-replay-buffer';
import { MediaChunkQueue } from '../../output/media-chunk-queue';
import { createProgramVideoCapture, stopProgramCapture } from '../../output/program-video-capture';

const REPLAY_PROBLEM = 'replay-problem';

interface ReplayChannel {
  track: RecordingTrackId;
  recorder: MediaRecorder;
  captureStream: MediaStream;
  buffer: WebmReplayBuffer;
  processing: MediaChunkQueue;
  startedAt: number;
}

interface ActiveReplayBuffer {
  channels: ReplayChannel[];
  startedAt: number;
  stoppedChannels: number;
  failure: Error | null;
  /** The host's event log knows of `failure`. */
  failureTold: boolean;
  finished: Promise<Error | null>;
  complete: (error: Error | null) => void;
}

function stopReplayChannels(channels: ReplayChannel[]): void {
  channels.forEach(({ recorder }) => { if (recorder.state === 'recording' || recorder.state === 'paused') recorder.stop(); });
  channels.forEach(({ captureStream }) => stopProgramCapture(captureStream));
}

export interface UseReplayBufferParams {
  api: StreamAPI;
  project: StreamProject | null;
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  ensureMixer: () => AudioMixerEngine;
  isClosing?: () => boolean;
  onEvent?: (event: RecordingEvent) => void;
  /** Whether this operator may control Stream now; says why not. For Retry in a notification. */
  mayControl?: () => boolean;
  working: boolean;
  setWorking: Dispatch<SetStateAction<boolean>>;
}

export interface UseReplayBufferResult {
  replayBufferStartedAt: number | null;
  replayBufferDurationSeconds: number;
  setReplayBufferDurationSeconds: Dispatch<SetStateAction<number>>;
  canSaveReplay: boolean;
  /** Why the buffer could not start, stopped, or could not save; null until the next start or save attempt. */
  replayBufferError: string | null;
  startReplayBuffer: () => Promise<void>;
  stopReplayBuffer: () => void;
  saveReplay: () => Promise<void>;
  /** Stop the buffer and await pending starts and replay saves. */
  drainForShutdown: () => Promise<void>;
  /** Whether the replay buffer is currently running — feeds `useWorkspace`'s collection/profile-switch gate. */
  isActive: () => boolean;
}

/** The rolling replay buffer: start/stop, the `canSaveReplay` gate, and saving the trailing window to a recording. */
export function useReplayBuffer(params: UseReplayBufferParams): UseReplayBufferResult {
  const { api, onEvent, project, programCanvasRef, ensureMixer, working, setWorking, mayControl = () => true } = params;
  const [replayBufferError, setReplayBufferError] = useState<string | null>(null);
  /** The channel card shows it too, until the next attempt. */
  const fail = (message: string, onRetry?: () => void) => { setReplayBufferError(message); showProblem(REPLAY_PROBLEM, message, { onRetry }); };
  const tellFailure = (active: ActiveReplayBuffer) => {
    if (!active.failure || active.failureTold) return;
    active.failureTold = true;
    onEvent?.({ output: 'replay', type: 'failed', error: friendlyError(active.failure) });
  };
  const failToStart = (message: string, onRetry: () => void) => {
    onEvent?.({ output: 'replay', type: 'failed', error: message });
    fail(message, onRetry);
  };
  const again = useRef({ start: () => undefined as void, save: () => undefined as void });
  const retryStart = () => { if (mayControl()) again.current.start(); };

  const [replayBufferStartedAt, setReplayBufferStartedAt] = useState<number | null>(null);
  const [replayBufferDurationSeconds, setReplayBufferDurationSeconds] = useState(30);
  const [canSaveReplay, setCanSaveReplay] = useState(false);

  const replayBuffer = useRef<ActiveReplayBuffer | null>(null);
  const pendingStart = useRef<Promise<void> | null>(null);
  const pendingSave = useRef<Promise<Error | null> | null>(null);
  const draining = useRef<Promise<void> | null>(null);

  useEffect(() => () => {
    if (replayBuffer.current) stopReplayChannels(replayBuffer.current.channels);
  }, []);

  const startReplaySession = async () => {
    if (!project) return;
    const canvas = programCanvasRef.current;
    if (!canvas) { failToStart('Program output is not ready.', retryStart); return; }
    setWorking(true);
    dismissProblem(REPLAY_PROBLEM);
    setReplayBufferError(null);
    const captureStreams: MediaStream[] = [];
    let activeSession: ActiveReplayBuffer | null = null;
    let startedChannels = 0;
    try {
      const audioMixer = ensureMixer();
      await audioMixer.resume();
      const videoStream = createProgramVideoCapture(canvas, project.output.frameRate, 'replay', (error) => {
        if (!activeSession) return;
        activeSession.failure ??= error;
        tellFailure(activeSession);
        fail(`Replay video capture failed: ${friendlyError(error)}`);
        stopReplayChannels(activeSession.channels);
      });
      captureStreams.push(videoStream);
      const videoMimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((candidate) => MediaRecorder.isTypeSupported(candidate));
      if (!videoMimeType) throw new Error('This system does not provide a supported WebM replay video encoder.');
      const audioMimeType = ['audio/webm;codecs=opus', 'audio/webm'].find((candidate) => MediaRecorder.isTypeSupported(candidate));
      if (project.output.recordingAudioTracks.length > 0 && !audioMimeType) throw new Error('This system does not provide a supported WebM replay audio encoder.');
      const channels: ReplayChannel[] = [{
        track: 0,
        recorder: new MediaRecorder(new MediaStream(videoStream.getVideoTracks()), {
          mimeType: videoMimeType, videoBitsPerSecond: project.output.recordingVideoBitrateKbps * 1000, videoKeyFrameIntervalDuration: 1000,
        } as MediaRecorderOptions),
        captureStream: videoStream,
        buffer: new WebmReplayBuffer('video', replayBufferDurationSeconds, project.output.frameRate),
        processing: new MediaChunkQueue(),
        startedAt: 0,
      }];
      for (const track of project.output.recordingAudioTracks) {
        const capture = new MediaStream(audioMixer.destinationFor(track).stream.getAudioTracks().map((audioTrack) => audioTrack.clone()));
        captureStreams.push(capture);
        channels.push({
          track,
          recorder: new MediaRecorder(capture, { mimeType: audioMimeType!, audioBitsPerSecond: project.output.recordingAudioBitrateKbps * 1000 }),
          captureStream: capture,
          buffer: new WebmReplayBuffer('audio', replayBufferDurationSeconds, project.output.frameRate),
          processing: new MediaChunkQueue(),
          startedAt: 0,
        });
      }
      let complete!: ActiveReplayBuffer['complete'];
      const finished = new Promise<Error | null>((resolve) => { complete = resolve; });
      const active: ActiveReplayBuffer = { channels, startedAt: Date.now(), stoppedChannels: 0, failure: null, failureTold: false, finished, complete };
      activeSession = active;
      replayBuffer.current = active;
      let ready = false;
      const stopAll = () => stopReplayChannels(channels);
      for (const channel of channels) {
        channel.recorder.addEventListener('dataavailable', (event) => {
          if (event.data.size === 0) return;
          channel.processing.enqueue(event.data, async (chunk) => {
            if (active.failure) return;
            channel.buffer.append(await chunk.arrayBuffer());
            // Saving depends on readiness, which usually changes only once.
            // Avoid rerendering the studio for every audio/video timeslice.
            if (replayBuffer.current === active && (channel.track === 0 || !ready)) {
              const next = channels[0]!.buffer.videoStart() !== null && channels.every((item) => item.buffer.ready);
              if (next !== ready) { ready = next; setCanSaveReplay(next); }
            }
          }, (error: unknown) => {
            active.failure ??= error instanceof Error ? error : new Error('Replay media could not be read.');
            tellFailure(active);
            fail(active.failure.message);
            stopAll();
          });
        });
        channel.recorder.addEventListener('error', () => {
          active.failure ??= new Error('Replay buffer stopped because a media encoder failed.');
          tellFailure(active);
          fail(active.failure.message);
          stopAll();
        });
        channel.recorder.addEventListener('stop', () => {
          stopProgramCapture(channel.captureStream);
          active.stoppedChannels += 1;
          if (active.stoppedChannels !== channels.length) return;
          active.channels.forEach((item) => stopProgramCapture(item.captureStream));
          if (replayBuffer.current === active) replayBuffer.current = null;
          setReplayBufferStartedAt(null);
          setCanSaveReplay(false);
          // A failure was told when it happened.
          if (!active.failure) onEvent?.({ output: 'replay', type: 'stopped' });
          active.complete(active.failure);
        }, { once: true });
      }
      for (const channel of channels) {
        channel.startedAt = performance.now();
        channel.recorder.start(1000);
        startedChannels += 1;
      }
      onEvent?.({ output: 'replay', type: 'started' });
      setReplayBufferStartedAt(active.startedAt);
    } catch (error) {
      if (activeSession && startedChannels > 0) {
        activeSession.failure = new Error(`Could not start every replay track: ${friendlyError(error)}`);
        activeSession.stoppedChannels += activeSession.channels.length - startedChannels;
        stopReplayChannels(activeSession.channels);
        setReplayBufferStartedAt(activeSession.startedAt);
        tellFailure(activeSession);
        fail(activeSession.failure.message);
        return;
      }
      if (activeSession && replayBuffer.current === activeSession) replayBuffer.current = null;
      captureStreams.forEach(stopProgramCapture);
      failToStart(`Could not start replay buffer: ${friendlyError(error)}`, () => again.current.start());
    } finally { setWorking(false); }
  };

  const startReplayBuffer = async () => {
    if (!project || replayBuffer.current || pendingStart.current || draining.current || working || params.isClosing?.()) return;
    const operation = startReplaySession();
    pendingStart.current = operation;
    try { await operation; }
    finally { if (pendingStart.current === operation) pendingStart.current = null; }
  };

  const stopReplayBuffer = () => {
    const active = replayBuffer.current;
    if (active) stopReplayChannels(active.channels);
  };

  const saveReplaySession = async (): Promise<Error | null> => {
    const active = replayBuffer.current;
    const videoChannel = active?.channels.find((channel) => channel.track === 0);
    if (!project || !active || !videoChannel) return null;
    setWorking(true);
    dismissProblem(REPLAY_PROBLEM);
    setReplayBufferError(null);
    let file: { id: string; name: string } | null = null;
    let closeAttempted = false;
    try {
      // Parse every timeslice already delivered before taking a consistent snapshot.
      await Promise.all(active.channels.map((channel) => channel.processing.drain()));
      if (active.failure) throw active.failure;
      const start = videoChannel.buffer.videoStart();
      if (start === null) throw new Error('No video keyframe is available yet.');
      const snapshots = active.channels.map((channel) => {
        const trackStart = start + (videoChannel.startedAt - channel.startedAt) / 1000;
        const blob = channel.buffer.snapshot(trackStart);
        if (!blob) throw new Error(channel.track === 0 ? 'No video keyframe is available yet.' : 'A replay audio track is not ready yet.');
        return { track: channel.track, blob };
      });
      file = await api.openRecording({
        container: project.output.recordingContainer,
        frameRate: project.output.frameRate,
        videoBitrateKbps: project.output.recordingVideoBitrateKbps,
        audioBitrateKbps: project.output.recordingAudioBitrateKbps,
        audioTracks: snapshots.filter((item) => item.track !== 0).map((item) => item.track as AudioTrack),
        rateControl: project.output.recordingRateControl,
        encoder: project.output.recordingVideoEncoder,
        encoderQuality: project.output.recordingEncoderQuality,
        hardwareEncoding: project.output.recordingHardwareEncoding,
        keyframeIntervalSeconds: project.output.recordingKeyframeIntervalSeconds,
      });
      if (!file) return null;
      for (const { track, blob } of snapshots) {
        // The recording IPC accepts at most 16 MiB per write.
        for (let offset = 0; offset < blob.size; offset += 1024 * 1024) {
          await api.writeRecordingChunk(file.id, track, await blob.slice(offset, offset + 1024 * 1024).arrayBuffer());
        }
      }
      closeAttempted = true;
      const name = await api.closeRecording(file.id);
      onEvent?.({ output: 'replay', type: 'saved', file: name });
      void savedRecordingActions(api, file.id).then((actions) => {
        // Nobody is left to use the buttons when the app closes.
        if (!draining.current && !params.isClosing?.()) announceSaved('replay', name, actions);
      });
      return null;
    } catch (error) {
      let detail = friendlyError(error);
      if (file && !closeAttempted) {
        try {
          const name = await api.closeRecording(file.id);
          detail += ` Partial replay saved as ${name}.`;
        } catch (closeError) { detail += ` ${friendlyError(closeError)}`; }
      }
      onEvent?.({ output: 'replay', type: 'save-failed', error: detail });
      const failure = new Error(`Replay could not be saved: ${detail}`);
      fail(failure.message, () => { if (mayControl()) again.current.save(); });
      return failure;
    } finally { setWorking(false); }
  };

  const saveReplay = async () => {
    if (working || pendingSave.current || draining.current || params.isClosing?.()) return;
    const operation = saveReplaySession();
    pendingSave.current = operation;
    try { await operation; }
    finally { if (pendingSave.current === operation) pendingSave.current = null; }
  };

  again.current = { start: () => void startReplayBuffer(), save: () => void saveReplay() };

  const drainForShutdown = () => {
    if (draining.current) return draining.current;
    const saving = pendingSave.current;
    const stopping = replayBuffer.current;
    const operation = (async () => {
      await pendingStart.current;
      const active = replayBuffer.current ?? stopping;
      if (replayBuffer.current) stopReplayBuffer();
      const [bufferFailure, saveFailure] = await Promise.all([active?.finished ?? null, saving]);
      if (bufferFailure && saveFailure) throw new Error(`${bufferFailure.message} ${saveFailure.message}`);
      if (bufferFailure || saveFailure) throw bufferFailure ?? saveFailure;
    })();
    draining.current = operation;
    const clear = () => { if (draining.current === operation) draining.current = null; };
    void operation.then(clear, clear);
    return operation;
  };

  return {
    replayBufferStartedAt, replayBufferDurationSeconds, setReplayBufferDurationSeconds, canSaveReplay, replayBufferError,
    startReplayBuffer, stopReplayBuffer, saveReplay, drainForShutdown,
    isActive: () => replayBuffer.current !== null,
  };
}
