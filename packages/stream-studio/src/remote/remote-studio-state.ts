import {
  flattenSourceNodes, getVisibleSourceIdsForScenes, updateStreamServiceSettings, validateStreamServiceSettings, REMOTE_MIXER_MAX_VOLUME,
  type RemoteChannelId, type RemoteStudioChannel, type RemoteStudioSource, type RemoteStudioState, type StreamSource,
} from '@lumacast/stream-model';
import { transitionOptions } from '../application/program-controls';
import { captureAudioEnabledForMixer } from '../application/mixer-sources';
import { channelRoute } from '../audio/channel-route';
import { CHANNEL_LABELS } from '../features/channels';
import { visibleOutputStatus } from '../features/streaming';
import { scrubText, secretsIn } from './scrub-text';
import type { RemoteStudioSourceValue } from './remote-studio-source';

export type RemoteService = 'youtube' | 'zoom' | 'custom';

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Values of a stored project or service setting that must never leave this machine, even inside an error message. */
export function studioSecrets({ features, runtime }: RemoteStudioSourceValue): string[] {
  const { customServer, streamKey, streamKeys, youtube, zoom } = features.streaming.streamServiceSettings;
  return secretsIn({
    keys: [customServer, streamKey, streamKeys, Object.keys(streamKeys)],
    identifiers: [youtube.broadcastId, zoom.selectedMeetingId, runtime.allSources.map((source) => [
      source.deviceId, source.audioDeviceId, source.captureId, source.captureBindingId, source.applicationPath, source.ndiUrlAddress, source.url,
    ])],
  });
}

export function isServiceConfigured({ api, features }: RemoteStudioSourceValue, service: RemoteService): boolean {
  const { streamServiceSettings: settings, streamServiceSettingsLoaded } = features.streaming;
  if (!streamServiceSettingsLoaded) return false;
  if (service === 'zoom') return api.platform !== 'linux' && Boolean(settings.zoom.selectedMeetingId);
  if (service === 'youtube' && settings.youtube.broadcastId) return true;
  return validateStreamServiceSettings(updateStreamServiceSettings(settings, { service })) === null;
}

/** Sources the mixer lists: what is on air first, then what only Preview has. */
function mixerSources({ platform, runtime: { project, activeScene, liveScene, allSources } }: RemoteStudioSourceValue): StreamSource[] {
  const program = getVisibleSourceIdsForScenes(project.scenes, [liveScene.id]);
  const preview = getVisibleSourceIdsForScenes(project.scenes, [activeScene.id]);
  const audible = allSources.filter((source) => captureAudioEnabledForMixer(source, platform));
  return [...audible.filter(({ id }) => program.has(id)), ...audible.filter(({ id }) => preview.has(id) && !program.has(id))];
}

function channelStates(source: RemoteStudioSourceValue, safe: (text: string) => string): RemoteStudioChannel[] {
  const { streaming, recording, replayBuffer, ndi } = source.features;
  const channel = (id: RemoteChannelId, rest: Omit<RemoteStudioChannel, 'id' | 'name' | 'message'> & { message?: string | null }): RemoteStudioChannel => ({
    id, name: CHANNEL_LABELS[id], ...rest, message: rest.message ? safe(rest.message).slice(0, 2000) : null,
  });
  const service = (id: RemoteService) => {
    const status = visibleOutputStatus(streaming.outputStatuses[id] ?? { state: 'stopped' }, id);
    const state = ({ stopped: 'off', connecting: 'starting', live: 'on', error: 'error' } as const)[status.state];
    return channel(id, {
      state, canStart: isServiceConfigured(source, id),
      message: state === 'starting' || state === 'error' ? status.message : null,
      startedAtMs: state === 'on' ? streaming.outputStartedAt[id] ?? null : null,
    });
  };
  const recordingState = () => {
    if (recording.recordingFinalizing) return channel('recording', { state: 'off', message: 'Saving recording', startedAtMs: null, canStart: false });
    const { recordingStartedAt: startedAt, recordingPausedAt: pausedAt, recordingError } = recording;
    const state = startedAt === null ? recordingError ? 'error' : 'off' : pausedAt === null ? 'on' : 'paused';
    return channel('recording', {
      state, canStart: true, message: recordingError,
      // Moved on by the pauses, so the time since then is the length of the recording.
      startedAtMs: startedAt !== null && state === 'on' ? startedAt + recording.recordingAccumulatedPauseMs : null,
    });
  };
  const replayOn = replayBuffer.replayBufferStartedAt !== null;
  const inUse = ndi.sendOwner !== null && !ndi.studioOwnsSender;
  return [
    service('youtube'), service('zoom'), service('custom'), recordingState(),
    channel('replay', {
      state: replayOn ? 'on' : replayBuffer.replayBufferError ? 'error' : 'off', canStart: true, canSave: replayOn && replayBuffer.canSaveReplay,
      message: replayBuffer.replayBufferError, startedAtMs: replayBuffer.replayBufferStartedAt,
    }),
    channel('ndi', {
      state: ndi.studioOwnsSender && ndi.sending ? 'on' : ndi.studioOwnsSender && ndi.starting ? 'starting' : ndi.sendError ? 'error' : 'off',
      message: inUse ? 'NDI is in use by another output on the host' : ndi.sendError,
      startedAtMs: null, canStart: source.ndiAvailable && !inUse,
    }),
  ];
}

/** What other machines may see of this studio. Built from named fields only, so a new project field is never sent by accident. */
export function buildRemoteStudioState(source: RemoteStudioSourceValue): Omit<RemoteStudioState, 'revision'> {
  const { features: { scenes, program }, runtime: { project } } = source;
  const secrets = studioSecrets(source);
  const safe = (text: string) => scrubText(text, secrets);
  const nameOf = (name: string) => safe(name).slice(0, 512);
  // The docks list the front source first, and scenes store it last.
  const rows = (nodes: readonly StreamSource[], depth: number): RemoteStudioSource[] => [...nodes].reverse().flatMap((node) => [
    { id: node.id, name: nameOf(node.name), kind: node.kind, visible: node.visible, depth },
    ...(node.kind === 'group' ? rows(node.children ?? [], Math.min(64, depth + 1)) : []),
  ]);
  return {
    studioMode: project.studioMode,
    previewSceneId: project.activeSceneId,
    programSceneId: program.programSceneId ?? project.liveSceneId,
    scenes: project.scenes.slice(0, 1000).map((scene) => ({ id: scene.id, name: nameOf(scene.name), sources: rows(scene.sources, 0).slice(0, 1000) })),
    transition: {
      type: scenes.transitionType, color: scenes.transitionColor.slice(0, 7), durationMs: scenes.transitionMs,
      active: scenes.transition !== null, types: transitionOptions.map(({ value }) => value),
    },
    canTransition: project.studioMode && scenes.transition === null && program.canTransition(project.activeSceneId),
    mixer: mixerSources(source).slice(0, 1000).map((input) => ({
      sourceId: input.id, name: nameOf(input.name), volume: clamp(input.volume, 0, REMOTE_MIXER_MAX_VOLUME), muted: !channelRoute(input).output,
    })),
    channels: channelStates(source, safe),
  };
}

export const findSceneSource = (source: RemoteStudioSourceValue, sceneId: string, sourceId: string): StreamSource | undefined => {
  const scene = source.runtime.project.scenes.find(({ id }) => id === sceneId);
  return scene && flattenSourceNodes(scene.sources).find(({ id }) => id === sourceId);
};
