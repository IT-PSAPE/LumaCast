import { captureAudioEnabledForMixer, parseRemoteStudioCommand, type RemoteChannelId, type RemoteStudioCommand, type StreamSource } from '@lumacast/stream-model';
import { transitionOptions } from '../application/program-controls';
import { channelRoute, toggleChannelOutput } from '../audio/channel-route';
import { CHANNEL_LABELS, NDI_NAME_STORAGE_KEY } from '../features/channels';
import { scrubText } from './scrub-text';
import { findSceneSource, isServiceConfigured, studioSecrets, type RemoteService } from './remote-studio-state';
import type { RemoteStudioSourceValue } from './remote-studio-source';

export type RemoteCommandResult = { ok: true } | { ok: false; reason: string };

export interface RemoteCommandPort {
  /** The studio as of the last render, or null while it is not loaded. */
  current: () => RemoteStudioSourceValue | null;
  /** Resolves once React has rendered everything set so far. */
  settle: () => Promise<void>;
}

const OK: RemoteCommandResult = { ok: true };
/** How often a waiting command looks whether the transition before it is over. */
const TRANSITION_POLL_MS = 50;
const refuse = (reason: string): RemoteCommandResult => ({ ok: false, reason });
const NOT_READY = 'Stream is not ready on the host';
const TRANSITION_RUNNING = 'A transition is already running';
const BUSY = 'The host is still busy with the last action';
/** The session tells the sender that nobody answered after 5 s. This is sooner, so a refusal is always heard and always true. */
const ANSWER_WITHIN_MS = 4_000;

/** The same limits as the fields on the host's own page. */
const DURATION_MS = { min: 50, max: 5000 } as const;

function ndiSenderName(fallback: string): string {
  try { return window.localStorage.getItem(NDI_NAME_STORAGE_KEY)?.trim() || fallback; } catch { return fallback; }
}

async function startChannel(id: RemoteChannelId, studio: RemoteStudioSourceValue, { current, settle }: RemoteCommandPort): Promise<RemoteCommandResult> {
  const { recording, replayBuffer, streaming, ndi } = studio.features;
  const failed = (message: string | null | undefined) => refuse(message || `${CHANNEL_LABELS[id]} could not start`);
  switch (id) {
    case 'recording':
      if (recording.recordingPausedAt !== null) { recording.resumeRecording(); return OK; }
      if (recording.isActive()) return OK;
      if (recording.recordingFinalizing) return refuse('The last recording is still being saved');
      if (studio.working) return refuse(BUSY);
      await recording.startRecording();
      await settle();
      return current()?.features.recording.isActive() ? OK : failed(current()?.features.recording.recordingError);
    case 'replay':
      if (replayBuffer.isActive()) return OK;
      if (studio.working) return refuse(BUSY);
      await replayBuffer.startReplayBuffer();
      await settle();
      return current()?.features.replayBuffer.isActive() ? OK : failed(current()?.features.replayBuffer.replayBufferError);
    case 'ndi': {
      if (!studio.ndiAvailable) return refuse('NDI is not available on the host');
      if (ndi.studioOwnsSender) return OK;
      if (ndi.sendOwner !== null) return refuse('NDI is in use by another output on the host');
      void ndi.startSending(ndiSenderName(studio.defaultNdiName), 1);
      await settle();
      const next = current()?.features.ndi;
      return next?.studioOwnsSender ? OK : failed(next?.sendError);
    }
    default: {
      const service: RemoteService = id;
      if (streaming.isOutputActive(service)) return OK;
      if (!streaming.streamServiceSettingsLoaded) return refuse(NOT_READY);
      if (studio.actions.hasProviderOperations()) return refuse('The host is still connecting an account');
      if (!isServiceConfigured(studio, service)) return refuse(`${CHANNEL_LABELS[id]} has to be set up on the host first`);
      // Never `startSelectedDestinations`: with nothing selected it opens a dialog on the host instead of answering.
      streaming.goLiveForService(service);
      await settle();
      const next = current()?.features.streaming;
      return next?.isOutputActive(service) ? OK : failed(next?.outputStatuses[service]?.message);
    }
  }
}

function stopChannel(id: RemoteChannelId, { features: { recording, replayBuffer, streaming, ndi } }: RemoteStudioSourceValue): RemoteCommandResult {
  switch (id) {
    case 'recording': recording.stopRecording(); break;
    case 'replay': replayBuffer.stopReplayBuffer(); break;
    case 'ndi': void ndi.stopSending(); break;
    default: streaming.stopStreaming(id);
  }
  return OK;
}

async function run(command: RemoteStudioCommand, studio: RemoteStudioSourceValue, port: RemoteCommandPort): Promise<RemoteCommandResult> {
  const { features: { workspace, scenes, sources, program, replayBuffer }, runtime: { project, allSources }, runInternal } = studio;
  const sceneExists = (id: string) => project.scenes.some((scene) => scene.id === id);
  const onAir = () => { const next = port.current(); return next?.features.program.programSceneId ?? next?.runtime.project.liveSceneId; };
  const switched = async (reached: () => boolean) => { await port.settle(); return reached() ? OK : refuse('The host could not change the scene'); };

  switch (command.type) {
    case 'chooseScene': {
      const { sceneId } = command;
      if (!sceneExists(sceneId)) return refuse('That scene no longer exists');
      if (project.studioMode) {
        if (project.activeSceneId !== sceneId) runInternal(() => scenes.chooseScene(sceneId));
        return switched(() => port.current()?.runtime.project.activeSceneId === sceneId);
      }
      if (onAir() === sceneId) return OK;
      if (scenes.transition) return refuse(TRANSITION_RUNNING);
      runInternal(() => scenes.chooseScene(sceneId));
      return switched(() => onAir() === sceneId);
    }
    case 'transition': {
      const { sceneId } = command;
      if (!sceneExists(sceneId)) return refuse('That scene no longer exists');
      if (scenes.transition) return refuse(TRANSITION_RUNNING);
      // False for a scene that is already on air as it stands.
      if (!program.canTransition(sceneId)) return onAir() === sceneId ? OK : refuse('That scene cannot go on air right now');
      runInternal(() => scenes.transitionToScene(sceneId));
      return switched(() => onAir() === sceneId);
    }
    case 'setTransition': {
      const type = transitionOptions.find(({ value }) => value === command.transitionType)?.value;
      if (!type) return refuse('The host does not have that transition');
      scenes.setTransitionType(type);
      scenes.setTransitionColor(command.color);
      scenes.setTransitionMs(Math.round(Math.min(DURATION_MS.max, Math.max(DURATION_MS.min, command.durationMs))));
      return OK;
    }
    case 'setStudioMode':
      if (project.studioMode === command.enabled) return OK;
      if (scenes.transition) return refuse(TRANSITION_RUNNING);
      if (workspace.sceneEdit) return refuse('The host is editing a scene');
      runInternal(scenes.toggleStudioMode);
      return OK;
    case 'setSourceVisible': {
      const { sceneId, sourceId, visible } = command;
      const source = findSceneSource(studio, sceneId, sourceId);
      if (!source) return refuse('That source no longer exists');
      if (source.visible !== visible) runInternal(() => sources.updateSource(sourceId, (current) => ({ ...current, visible })));
      return OK;
    }
    case 'setMixer': {
      const source = allSources.find(({ id }) => id === command.sourceId);
      if (!source || !captureAudioEnabledForMixer(source, studio.platform)) return refuse('That mixer channel no longer exists');
      const patch: Partial<Pick<StreamSource, 'volume' | 'muted' | 'audioMonitoring'>> = {
        ...(command.volume === undefined ? {} : { volume: command.volume }),
        ...(command.muted === undefined || channelRoute(source).output !== command.muted ? {} : toggleChannelOutput(source)),
      };
      if (Object.keys(patch).length > 0) runInternal(() => sources.updateSourceAudio(source.id, patch));
      return OK;
    }
    case 'startChannel': return startChannel(command.channelId, studio, port);
    case 'stopChannel': return stopChannel(command.channelId, studio);
    case 'saveReplay': {
      if (!replayBuffer.isActive()) return refuse('Start the replay buffer first');
      if (!replayBuffer.canSaveReplay) return refuse('There is nothing to save yet');
      if (studio.working) return refuse(BUSY);
      await replayBuffer.saveReplay();
      await port.settle();
      const error = port.current()?.features.replayBuffer.replayBufferError;
      return error ? refuse(error) : OK;
    }
  }
}

export interface RemoteCommandOptions {
  /** Why the sender may not do this, or null. Asked when the command's turn comes: the role can move while it waits. */
  refusal?: () => string | null;
  /** When the session took the command in, on this machine's clock. Now, when it is not known. */
  receivedAtMs?: number;
  /** For a sender on this machine, who can wait longer than a session does. A scene then also waits for the transition before it. */
  waitMs?: number;
}

export type RemoteCommandRunner = (command: unknown, options?: RemoteCommandOptions) => Promise<RemoteCommandResult>;

/** Scenes, sources and the mixer: quick, and every other command follows the ones before it, so an output starts on the right scene. */
const STUDIO = 'studio';
/** Starting or saving a file takes the whole studio's `working` flag, so only one of these runs at a time. */
const FILE = 'file';

function lanesOf(command: RemoteStudioCommand): string[] {
  switch (command.type) {
    case 'saveReplay': return ['replay', FILE];
    case 'startChannel': return command.channelId === 'recording' || command.channelId === 'replay' ? [command.channelId, FILE] : [command.channelId];
    case 'stopChannel': return [command.channelId];
    default: return [STUDIO];
  }
}

function stillRunning(command: RemoteStudioCommand): string {
  if (command.type === 'saveReplay') return 'The host is still saving the replay';
  return command.type === 'startChannel' ? `${CHANNEL_LABELS[command.channelId]} is still starting on the host` : BUSY;
}

/**
 * Runs commands from another machine. Those that touch the same thing run in order, each after the studio has rendered
 * what the one before it did: the studio decides from its last render, so two transitions in one tick would otherwise
 * both pass. A slow output holds back only its own commands. A command that could not begin in time never runs. This
 * machine's automations send theirs the same way, so the two never cross.
 */
export function createRemoteCommandRunner(port: RemoteCommandPort): RemoteCommandRunner {
  const lanes = new Map<string, Promise<void>>();

  const perform = async (command: RemoteStudioCommand, blocked: () => string | null, begin: () => void, patient: boolean): Promise<RemoteCommandResult> => {
    let secrets: string[] = [];
    try {
      await port.settle();
      if (patient && (command.type === 'transition' || command.type === 'chooseScene')) {
        while (port.current()?.features.scenes.transition && blocked() === null) await new Promise((resolve) => { setTimeout(resolve, TRANSITION_POLL_MS); });
      }
      const reason = blocked();
      if (reason !== null) return refuse(reason);
      const studio = port.current();
      if (!studio) return refuse(NOT_READY);
      secrets = studioSecrets(studio);
      begin();
      const result = await run(command, studio, port);
      return result.ok ? result : refuse(scrubText(result.reason, secrets));
    } catch (error) {
      return refuse(scrubText(error instanceof Error && error.message ? error.message : 'The host could not do that', secrets));
    }
  };

  return (value, { refusal = () => null, receivedAtMs = Date.now(), waitMs } = {}) => {
    const command = parseRemoteStudioCommand(value);
    if (!command) return Promise.resolve(refuse('The host does not understand that command'));
    const deadline = Math.min(receivedAtMs, Date.now()) + (waitMs ?? ANSWER_WITHIN_MS);
    return new Promise((resolve) => {
      let answered = false;
      let begun = false;
      const answer = (result: RemoteCommandResult) => {
        answered = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => answer(refuse(begun ? stillRunning(command) : BUSY)), Math.max(0, deadline - Date.now()));
      // The clock as well as the timer: a window that was frozen has run no timers.
      const blocked = () => answered || Date.now() >= deadline ? BUSY : refusal();

      const own = lanesOf(command);
      const earlier = Promise.all([STUDIO, ...own].map((lane) => lanes.get(lane)));
      const done = earlier.then(async () => answer(await perform(command, blocked, () => { begun = true; }, waitMs !== undefined)));
      for (const lane of own) lanes.set(lane, done);
    });
  };
}
