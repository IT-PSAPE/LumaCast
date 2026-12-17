import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { pauseRecordingChannels, resumeRecordingChannels, stopRecordingChannels } from '../../output/recording-controls';
import { validateRecordingFilenameFormat, createDefaultStreamRecordingPreferences } from '@lumacast/stream-model';
import type { AudioMixerEngine } from '../../audio/audio-mixer';
import type { RecordingTrackId, RecoveryFile, StreamAPI, StreamProject, StreamRecordingPreferences } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';

interface ActiveRecording {
  id: string;
  channels: Array<{ track: RecordingTrackId; recorder: MediaRecorder; captureStream: MediaStream }>;
  startedAt: number;
  pausedAt: number | null;
  accumulatedPauseMs: number;
  writeQueue: Promise<void>;
  failure: unknown;
  stoppedChannels: number;
  finished: Promise<Error | null>;
  complete: (error: Error | null) => void;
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
  /** Whether a recording is actively writing right now (false while paused, unlike `isActive`) — feeds the Ctrl+Shift+R hotkey. */
  isActivelyRecording: () => boolean;
}

/** Program-output recording: start/pause/resume/stop, the recordings folder/remux actions, and recording preferences. Mirrors the former inline App.tsx implementation exactly. */
export function useRecording(params: UseRecordingParams): UseRecordingResult {
  const { api, appName, project, programCanvasRef, ensureMixer, setActionError, working, setWorking } = params;
  const [recordingError, setRecordingError] = useState<string | null>(null);
  /** The notification stays; the channel card shows the same failure until the next attempt. */
  const fail = (message: string) => { setRecordingError(message); setActionError(message); };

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
    void api.listRecoveryFiles().then((files) => { if (active) setRecoveryFiles(files); }).catch(() => undefined);
    return () => { active = false; };
  }, [api]);

  useEffect(() => () => {
    if (recording.current) stopRecordingChannels(recording.current.channels);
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
    if (!canvas) { fail('Program output is not ready.'); return; }
    setWorking(true);
    setActionError('');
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
      const videoCapture = canvas.captureStream(project.output.frameRate);
      captureStreams.push(videoCapture);
      const channels: ActiveRecording['channels'] = [{
        track: 0,
        recorder: new MediaRecorder(new MediaStream(videoCapture.getVideoTracks()), { mimeType: videoMimeType, videoBitsPerSecond: project.output.recordingVideoBitrateKbps * 1000 }),
        captureStream: videoCapture,
      }];
      for (const track of project.output.recordingAudioTracks) {
        const capture = new MediaStream(audioMixer.destinationFor(track).stream.getAudioTracks().map((audioTrack) => audioTrack.clone()));
        captureStreams.push(capture);
        channels.push({
          track,
          recorder: new MediaRecorder(capture, { mimeType: audioMimeType!, audioBitsPerSecond: project.output.recordingAudioBitrateKbps * 1000 }),
          captureStream: capture,
        });
      }
      let complete!: ActiveRecording['complete'];
      const finished = new Promise<Error | null>((resolve) => { complete = resolve; });
      const active: ActiveRecording = { id: file.id, channels, startedAt: Date.now(), pausedAt: null, accumulatedPauseMs: 0, writeQueue: Promise.resolve(), failure: null, stoppedChannels: 0, finished, complete };
      activeSession = active;
      recording.current = active;
      const stopAll = () => stopRecordingChannels(channels);
      const finish = () => {
        active.stoppedChannels += 1;
        if (active.stoppedChannels !== channels.length) return;
        setRecordingFinalizing(true);
        void (async () => {
          let failure: Error | null = null;
          try {
            await active.writeQueue;
            const name = await api.closeRecording(active.id);
            if (active.failure) {
              failure = new Error(`Saved partial recording ${name}. ${friendlyError(active.failure)}`);
              fail(failure.message);
            } else {
              setRecordingError(null);
              setActionError(`Saved ${name}`);
            }
          } catch (error) {
            const detail = friendlyError(error);
            failure = new Error(`Recording could not be completed: ${detail}${active.failure ? ` ${friendlyError(active.failure)}` : ''}`);
            fail(failure.message);
          } finally {
            active.channels.forEach((channel) => channel.captureStream.getTracks().forEach((track) => track.stop()));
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
          active.writeQueue = active.writeQueue.then(async () => {
            await api.writeRecordingChunk(active.id, channel.track, await event.data.arrayBuffer());
          }).catch((error) => {
            active.failure ??= error;
            fail(`Recording write failed: ${friendlyError(error)}`);
            stopAll();
          });
        });
        channel.recorder.addEventListener('error', () => {
          active.failure ??= new Error('A recording media encoder failed.');
          stopAll();
        });
        channel.recorder.addEventListener('stop', finish, { once: true });
      }
      for (const { recorder } of channels) {
        recorder.start(1000);
        startedChannels += 1;
      }
      setRecordingStartedAt(active.startedAt);
      setRecordingPausedAt(null);
      setRecordingAccumulatedPauseMs(0);
    } catch (error) {
      if (activeSession && startedChannels > 0) {
        activeSession.failure = error;
        activeSession.stoppedChannels += activeSession.channels.length - startedChannels;
        activeSession.channels.slice(0, startedChannels).forEach(({ recorder }) => { if (recorder.state === 'recording') recorder.stop(); });
        setRecordingStartedAt(activeSession.startedAt);
        setRecordingPausedAt(null);
        setRecordingAccumulatedPauseMs(0);
        fail(`Could not start every recording track: ${friendlyError(error)}`);
        return;
      }
      if (activeSession && recording.current === activeSession) recording.current = null;
      captureStreams.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
      if (file) {
        try { await api.abortRecording(file.id); }
        catch (abortError) {
          const failure = new Error(`Could not start recording: ${friendlyError(error)} Recording cleanup failed: ${friendlyError(abortError)}`);
          fail(failure.message);
          throw failure;
        }
      }
      fail(`Could not start recording: ${friendlyError(error)}`);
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

  const stopRecording = () => {
    const active = recording.current;
    if (active) stopRecordingChannels(active.channels);
  };

  const drainForShutdown = () => {
    if (draining.current) return draining.current;
    const stopping = recording.current;
    const operation = (async () => {
      await pendingStart.current;
      const active = recording.current ?? stopping;
      if (!active) return;
      stopRecordingChannels(active.channels);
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
    active.pausedAt = Date.now();
    setRecordingPausedAt(active.pausedAt);
  };

  const resumeRecording = () => {
    const active = recording.current;
    if (!active || active.pausedAt === null) return;
    if (!resumeRecordingChannels(active.channels)) {
      setActionError('Recording tracks could not be resumed together.');
      return;
    }
    active.accumulatedPauseMs += Math.max(0, Date.now() - active.pausedAt);
    active.pausedAt = null;
    setRecordingAccumulatedPauseMs(active.accumulatedPauseMs);
    setRecordingPausedAt(null);
  };

  return {
    recordingStartedAt, recordingPausedAt, recordingAccumulatedPauseMs, recordingFinalizing,
    recordingPreferences, setRecordingPreferences, recordingPreferencesError, recordingError,
    startRecording, stopRecording, drainForShutdown, pauseRecording, resumeRecording,
    showRecordingsFolder, recoveryFiles, recoverRecordingFile, discardRecoveryFile, dismissRecoveryFiles: () => setRecoveryFiles([]), remuxRecording, chooseRecordingDirectory, useDefaultRecordingDirectory,
    handleRecordingFilenameBlur,
    isActive: () => recording.current !== null,
    isActivelyRecording: () => recording.current?.channels.some(({ recorder }) => recorder.state === 'recording') ?? false,
  };
}
