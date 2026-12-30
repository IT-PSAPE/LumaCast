import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { pauseRecordingChannels, resumeRecordingChannels, stopRecordingChannels } from '../../output/recording-controls';
import { validateRecordingFilenameFormat, createDefaultStreamRecordingPreferences } from '@lumacast/stream-model';
import type { AudioMixerEngine } from '../../audio/audio-mixer';
import type { RecordingTrackId, RecoveryFile, StreamAPI, StreamProject, StreamRecordingPreferences } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { dismissProblem, showProblem, type ProblemOptions } from '../../shared/problem';
import type { RecordingEvent } from '../../shared/recording-event';
import { announceSaved, savedRecordingActions } from '../../shared/saved-recording';
import { MediaChunkQueue } from '../../output/media-chunk-queue';
import { createProgramVideoCapture, pauseProgramCapture, resumeProgramCapture, stopProgramCapture } from '../../output/program-video-capture';

interface ActiveRecording {
  id: string;
  channels: Array<{ track: RecordingTrackId; recorder: MediaRecorder; captureStream: MediaStream; writes: MediaChunkQueue }>;
  startedAt: number;
  pausedAt: number | null;
  accumulatedPauseMs: number;
  failure: unknown;
  /** The host's event log knows of `failure`. */
  failureTold: boolean;
  abandoned: boolean;
  stoppedChannels: number;
  finished: Promise<Error | null>;
  complete: (error: Error | null) => void;
}

function stopRecordingSessionChannels(channels: ActiveRecording['channels']): void {
  stopRecordingChannels(channels);
  channels.forEach(({ captureStream }) => stopProgramCapture(captureStream));
}

const RECORDING_PROBLEM = 'recording-problem';
const RECORDING_DRAIN_TIMEOUT_MS = 10_000;
const RECORDING_ABORT_TIMEOUT_MS = 2_000;

async function waitForRecordingTask<T>(task: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    })]);
  } finally { if (timeout) clearTimeout(timeout); }
}

export interface UseRecordingParams {
  api: StreamAPI;
  /** Names the default filename format shown until the saved preferences load. */
  appName?: string;
  project: StreamProject | null;
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  ensureMixer: () => AudioMixerEngine;
  setActionError: (message: string) => void;
  isClosing?: () => boolean;
  onEvent?: (event: RecordingEvent) => void;
  /** Whether this operator may control Stream now; says why not. For Retry in a notification. */
  mayControl?: () => boolean;
  working: boolean;
  setWorking: Dispatch<SetStateAction<boolean>>;
}

export interface UseRecordingResult {
  /** Why the last recording could not start, stopped, or ended partial; null until the next start attempt or after a clean save. */
  recordingError: string | null;
  recordingStartedAt: number | null;
  recordingPausedAt: number | null;
  recordingAccumulatedPauseMs: number;
  recordingFinalizing: boolean;
  recordingPreferences: StreamRecordingPreferences;
  setRecordingPreferences: Dispatch<SetStateAction<StreamRecordingPreferences>>;
  recordingPreferencesError: string;
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  /** Stop recording and await pending opens, final chunks, and file finalization. */
  drainForShutdown: () => Promise<void>;
  pauseRecording: () => void;
  resumeRecording: () => void;
  showRecordingsFolder: () => void;
  /** Orphaned recordings from a previous failed finalize, listed on launch until recovered or discarded. */
  recoveryFiles: RecoveryFile[];
  recoverRecordingFile: (name: string) => Promise<void>;
  discardRecoveryFile: (name: string) => Promise<void>;
  dismissRecoveryFiles: () => void;
  remuxRecording: () => Promise<void>;
  chooseRecordingDirectory: () => Promise<void>;
  useDefaultRecordingDirectory: () => Promise<void>;
  handleRecordingFilenameBlur: (filenameFormat: string) => Promise<void>;
  /** Whether a recording is currently in progress — feeds `useWorkspace`'s collection/profile-switch gate. */
  isActive: () => boolean;
}

/** Program-output recording: start/pause/resume/stop, the recordings folder/remux actions, and recording preferences. Mirrors the former inline App.tsx implementation exactly. */
export function useRecording(params: UseRecordingParams): UseRecordingResult {
  const { api, onEvent, appName, project, programCanvasRef, ensureMixer, setActionError, working, setWorking, mayControl = () => true } = params;
  const [recordingError, setRecordingError] = useState<string | null>(null);
  /** The channel card shows it too, until the next attempt. */
  const fail = (message: string, onRetry?: () => void, actions?: ProblemOptions['actions']) => { setRecordingError(message); showProblem(RECORDING_PROBLEM, message, { onRetry, actions }); };
  const tellFailure = (active: ActiveRecording) => {
    if (!active.failure || active.failureTold) return;
    active.failureTold = true;
    onEvent?.({ output: 'recording', type: 'failed', error: friendlyError(active.failure) });
  };
  const failToStart = (message: string, onRetry?: () => void) => {
    onEvent?.({ output: 'recording', type: 'failed', error: message });
    fail(message, onRetry);
  };
  const startAgain = useRef<() => void>(() => undefined);
  const retry = () => { if (mayControl()) startAgain.current(); };

  const [recordingStartedAt, setRecordingStartedAt] = useState<number | null>(null);
  const [recordingPausedAt, setRecordingPausedAt] = useState<number | null>(null);
  const [recordingAccumulatedPauseMs, setRecordingAccumulatedPauseMs] = useState(0);
  const [recordingFinalizing, setRecordingFinalizing] = useState(false);
  const [recordingPreferences, setRecordingPreferences] = useState<StreamRecordingPreferences>(() => createDefaultStreamRecordingPreferences(appName));
  const [recordingPreferencesError, setRecordingPreferencesError] = useState('');

  const [recoveryFiles, setRecoveryFiles] = useState<RecoveryFile[]>([]);

  const recording = useRef<ActiveRecording | null>(null);
  const pendingStart = useRef<Promise<void> | null>(null);
  const draining = useRef<Promise<void> | null>(null);
  const recordingPreferencesRef = useRef(recordingPreferences);
  recordingPreferencesRef.current = recordingPreferences;
  const setActionErrorRef = useRef(setActionError);
  setActionErrorRef.current = setActionError;

  useEffect(() => {
    let active = true;
    void api.loadRecordingPreferences().then((preferences) => {
      if (!active) return;
      recordingPreferencesRef.current = preferences;
      setRecordingPreferences(preferences);
    }).catch((error) => {
      if (active) setRecordingPreferencesError(`Recording preferences could not be loaded: ${friendlyError(error)}`);
    });
    return () => { active = false; };
  }, [api]);

  useEffect(() => {
    let active = true;
    void api.listRecoveryFiles().then((files) => { if (active) setRecoveryFiles(files); }).catch((error) => {
      // Saying nothing would look as if there were none.
      if (active) setActionErrorRef.current(`Unfinished recordings could not be checked: ${friendlyError(error)}`);
    });
    return () => { active = false; };
  }, [api]);

  useEffect(() => () => {
    if (recording.current) stopRecordingSessionChannels(recording.current.channels);
  }, []);

  const persistRecordingFilenameFormat = async (filenameFormat: string) => {
    setRecordingPreferencesError('');
    try {
      const next = await api.saveRecordingFilenameFormat(filenameFormat);
      recordingPreferencesRef.current = next;
      setRecordingPreferences(next);
    } catch (error) {
      setRecordingPreferences(recordingPreferencesRef.current);
      setRecordingPreferencesError(`Recording preferences could not be saved: ${friendlyError(error)}`);
      throw error;
    }
  };

  const handleRecordingFilenameBlur = async (filenameFormat: string) => {
    if (!validateRecordingFilenameFormat(filenameFormat)) {
      setRecordingPreferences(recordingPreferencesRef.current);
      setRecordingPreferencesError('Use a valid filename format.');
      return;
    }
    await persistRecordingFilenameFormat(filenameFormat);
  };

  const chooseRecordingDirectory = async () => {
    setRecordingPreferencesError('');
    try {
      const next = await api.chooseRecordingDirectory();
      if (!next) return;
      recordingPreferencesRef.current = next;
      setRecordingPreferences(next);
    } catch (error) {
      setRecordingPreferencesError(`Recording folder could not be selected: ${friendlyError(error)}`);
    }
  };

  const useDefaultRecordingDirectory = async () => {
    setRecordingPreferencesError('');
    try {
      const next = await api.useDefaultRecordingDirectory();
      recordingPreferencesRef.current = next;
      setRecordingPreferences(next);
    } catch (error) {
      setRecordingPreferencesError(`Recording preferences could not be saved: ${friendlyError(error)}`);
    }
  };

  const startRecordingSession = async () => {
    if (!project) return;
    const canvas = programCanvasRef.current;
    if (!canvas) { failToStart('Program output is not ready.', retry); return; }
    setWorking(true);
    dismissProblem(RECORDING_PROBLEM);
    setRecordingError(null);
    let file: { id: string; name: string } | null = null;
    const captureStreams: MediaStream[] = [];
    let activeSession: ActiveRecording | null = null;
    let startedChannels = 0;
    try {
      file = await api.openRecording({
        container: project.output.recordingContainer,
        frameRate: project.output.frameRate,
        videoBitrateKbps: project.output.recordingVideoBitrateKbps,
        audioBitrateKbps: project.output.recordingAudioBitrateKbps,
        audioTracks: project.output.recordingAudioTracks,
        rateControl: project.output.recordingRateControl,
        encoder: project.output.recordingVideoEncoder,
        encoderQuality: project.output.recordingEncoderQuality,
        hardwareEncoding: project.output.recordingHardwareEncoding,
        keyframeIntervalSeconds: project.output.recordingKeyframeIntervalSeconds,
      });
      if (!file) return;
      const audioMixer = ensureMixer();
      await audioMixer.resume();
      const videoMimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((candidate) => MediaRecorder.isTypeSupported(candidate));
      if (!videoMimeType) throw new Error('This system does not provide a supported WebM video encoder.');
      const audioMimeType = ['audio/webm;codecs=opus', 'audio/webm'].find((candidate) => MediaRecorder.isTypeSupported(candidate));
      if (project.output.recordingAudioTracks.length > 0 && !audioMimeType) throw new Error('This system does not provide a supported WebM audio encoder.');
      const videoCapture = createProgramVideoCapture(canvas, project.output.frameRate, 'recording', (error) => {
        if (!activeSession) return;
        activeSession.failure ??= error;
        stopRecordingSessionChannels(activeSession.channels);
      });
      captureStreams.push(videoCapture);
      const channels: ActiveRecording['channels'] = [{
        track: 0,
        recorder: new MediaRecorder(new MediaStream(videoCapture.getVideoTracks()), { mimeType: videoMimeType, videoBitsPerSecond: project.output.recordingVideoBitrateKbps * 1000 }),
        captureStream: videoCapture,
        writes: new MediaChunkQueue(),
      }];
      for (const track of project.output.recordingAudioTracks) {
        const capture = new MediaStream(audioMixer.destinationFor(track).stream.getAudioTracks().map((audioTrack) => audioTrack.clone()));
        captureStreams.push(capture);
        channels.push({
          track,
          recorder: new MediaRecorder(capture, { mimeType: audioMimeType!, audioBitsPerSecond: project.output.recordingAudioBitrateKbps * 1000 }),
          captureStream: capture,
          writes: new MediaChunkQueue(),
        });
      }
      let complete!: ActiveRecording['complete'];
      const finished = new Promise<Error | null>((resolve) => { complete = resolve; });
      const active: ActiveRecording = { id: file.id, channels, startedAt: Date.now(), pausedAt: null, accumulatedPauseMs: 0, failure: null, failureTold: false, abandoned: false, stoppedChannels: 0, finished, complete };
      activeSession = active;
      recording.current = active;
      const stopAll = () => stopRecordingSessionChannels(channels);
      const finish = () => {
        active.stoppedChannels += 1;
        if (active.stoppedChannels !== channels.length) return;
        setRecordingFinalizing(true);
        void (async () => {
          let failure: Error | null = null;
          try {
            try {
              await waitForRecordingTask(Promise.all(active.channels.map((channel) => channel.writes.drain())),
                RECORDING_DRAIN_TIMEOUT_MS, 'Recording writes stopped responding.');
            } catch (error) {
              active.abandoned = true;
              try {
                await waitForRecordingTask(api.abortRecording(active.id, true), RECORDING_ABORT_TIMEOUT_MS, 'Recovery could not be confirmed.');
              } catch (abortError) {
                throw new Error(`${friendlyError(error)} ${friendlyError(abortError)}`, { cause: abortError });
              }
              throw new Error(`${friendlyError(error)} Captured tracks were retained for recovery.`, { cause: error });
            }
            const offer = savedRecordingActions(api, active.id);
            const name = await api.closeRecording(active.id);
            // Nobody is left to use the buttons when the app closes.
            const actions = draining.current || params.isClosing?.() ? undefined : await offer;
            if (active.failure) {
              failure = new Error(`Saved partial recording ${name}. ${friendlyError(active.failure)}`);
              tellFailure(active);
              onEvent?.({ output: 'recording', type: 'saved', file: name, partial: true });
              fail(failure.message, undefined, actions);
            } else {
              setRecordingError(null);
              onEvent?.({ output: 'recording', type: 'saved', file: name });
              if (actions) announceSaved('recording', name, actions);
            }
          } catch (error) {
            const detail = friendlyError(error);
            failure = new Error(`Recording could not be completed: ${detail}${active.failure ? ` ${friendlyError(active.failure)}` : ''}`);
            tellFailure(active);
            onEvent?.({ output: 'recording', type: 'save-failed', error: detail });
            fail(failure.message);
          } finally {
            active.channels.forEach((channel) => stopProgramCapture(channel.captureStream));
            if (recording.current === active) recording.current = null;
            setRecordingStartedAt(null);
            setRecordingPausedAt(null);
            setRecordingAccumulatedPauseMs(0);
            setRecordingFinalizing(false);
            active.complete(failure);
          }
        })();
      };
      for (const channel of channels) {
        channel.recorder.addEventListener('dataavailable', (event) => {
          if (event.data.size === 0) return;
          channel.writes.enqueue(event.data, async (chunk) => {
            if (active.abandoned) return;
            const bytes = await chunk.arrayBuffer();
            if (!active.abandoned) await api.writeRecordingChunk(active.id, channel.track, bytes);
          }, (error) => {
            if (active.abandoned) return;
            active.failure ??= error;
            tellFailure(active);
            fail(`Recording write failed: ${friendlyError(error)}`);
            stopAll();
          });
        });
        channel.recorder.addEventListener('error', () => {
          active.failure ??= new Error('A recording media encoder failed.');
          stopAll();
        });
        channel.recorder.addEventListener('stop', () => { stopProgramCapture(channel.captureStream); finish(); }, { once: true });
      }
      for (const { recorder } of channels) {
        recorder.start(1000);
        startedChannels += 1;
      }
      onEvent?.({ output: 'recording', type: 'started' });
      setRecordingStartedAt(active.startedAt);
      setRecordingPausedAt(null);
      setRecordingAccumulatedPauseMs(0);
    } catch (error) {
      if (activeSession && startedChannels > 0) {
        activeSession.failure = error;
        activeSession.stoppedChannels += activeSession.channels.length - startedChannels;
        stopRecordingSessionChannels(activeSession.channels);
        setRecordingStartedAt(activeSession.startedAt);
        setRecordingPausedAt(null);
        setRecordingAccumulatedPauseMs(0);
        tellFailure(activeSession);
        fail(`Could not start every recording track: ${friendlyError(error)}`, retry);
        return;
      }
      if (activeSession && recording.current === activeSession) recording.current = null;
      captureStreams.forEach(stopProgramCapture);
      if (file) {
        try { await api.abortRecording(file.id); }
        catch (abortError) {
          const failure = new Error(`Could not start recording: ${friendlyError(error)} Recording cleanup failed: ${friendlyError(abortError)}`);
          failToStart(failure.message);
          throw failure;
        }
      }
      failToStart(`Could not start recording: ${friendlyError(error)}`, retry);
    } finally { setWorking(false); }
  };

  const startRecording = async () => {
    if (!project || recording.current || pendingStart.current || draining.current || working || params.isClosing?.()) return;
    const operation = startRecordingSession();
    pendingStart.current = operation;
    try { await operation; }
    catch { /* The session reports cleanup failures and shutdown also observes them. */ }
    finally { if (pendingStart.current === operation) pendingStart.current = null; }
  };

  startAgain.current = () => void startRecording();

  const stopRecording = () => {
    const active = recording.current;
    if (active) stopRecordingSessionChannels(active.channels);
  };

  const drainForShutdown = () => {
    if (draining.current) return draining.current;
    const stopping = recording.current;
    const operation = (async () => {
      await pendingStart.current;
      const active = recording.current ?? stopping;
      if (!active) return;
      stopRecordingSessionChannels(active.channels);
      const failure = await active.finished;
      if (failure) throw failure;
    })();
    draining.current = operation;
    const clear = () => { if (draining.current === operation) draining.current = null; };
    void operation.then(clear, clear);
    return operation;
  };

  const showRecordingsFolder = () => {
    void api.showRecordingsFolder().catch((error) => setActionError(`Recordings folder could not be opened: ${friendlyError(error)}`));
  };

  const recoverRecordingFile = async (name: string) => {
    try {
      const recovered = await api.recoverRecordingFile(name);
      setRecoveryFiles((files) => files.filter((file) => file.name !== name));
      setActionError(`Saved recovered recording: ${recovered}`);
    } catch (error) {
      setActionError(`Recording could not be recovered: ${friendlyError(error)}`);
    }
  };

  const discardRecoveryFile = async (name: string) => {
    try {
      await api.discardRecoveryFile(name);
      setRecoveryFiles((files) => files.filter((file) => file.name !== name));
    } catch (error) {
      setActionError(`Recovery file could not be discarded: ${friendlyError(error)}`);
    }
  };

  const remuxRecording = async () => {
    if (working) return;
    setActionError('');
    setWorking(true);
    try {
      const name = await api.remuxRecording();
      if (name) setActionError(`Saved remuxed recording: ${name}`);
    } catch (error) {
      setActionError(`Recording could not be remuxed: ${friendlyError(error)}`);
    } finally {
      setWorking(false);
    }
  };

  const pauseRecording = () => {
    const active = recording.current;
    if (!active) return;
    if (!pauseRecordingChannels(active.channels)) {
      setActionError('Recording tracks could not be paused together.');
      return;
    }
    active.channels.forEach(({ captureStream }) => pauseProgramCapture(captureStream));
    active.pausedAt = Date.now();
    setRecordingPausedAt(active.pausedAt);
    onEvent?.({ output: 'recording', type: 'paused' });
  };

  const resumeRecording = () => {
    const active = recording.current;
    if (!active || active.pausedAt === null) return;
    if (!resumeRecordingChannels(active.channels)) {
      setActionError('Recording tracks could not be resumed together.');
      return;
    }
    active.channels.forEach(({ captureStream }) => resumeProgramCapture(captureStream));
    active.accumulatedPauseMs += Math.max(0, Date.now() - active.pausedAt);
    active.pausedAt = null;
    setRecordingAccumulatedPauseMs(active.accumulatedPauseMs);
    setRecordingPausedAt(null);
    onEvent?.({ output: 'recording', type: 'resumed' });
  };

  return {
    recordingStartedAt, recordingPausedAt, recordingAccumulatedPauseMs, recordingFinalizing,
    recordingPreferences, setRecordingPreferences, recordingPreferencesError, recordingError,
    startRecording, stopRecording, drainForShutdown, pauseRecording, resumeRecording,
    showRecordingsFolder, recoveryFiles, recoverRecordingFile, discardRecoveryFile, dismissRecoveryFiles: () => setRecoveryFiles([]), remuxRecording, chooseRecordingDirectory, useDefaultRecordingDirectory,
    handleRecordingFilenameBlur,
    isActive: () => recording.current !== null,
  };
}
