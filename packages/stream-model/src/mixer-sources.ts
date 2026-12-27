import { captureAudioModeForSource } from './capture-audio';
import type { StreamScene, StreamSceneSummary, StreamSource } from './desktop-api';
import type { StreamPlatform } from './platform-capabilities';
import { carriesPageAudio } from './online-video';
import { flattenSourceNodes } from './source-tree';

/** Whether a source can carry audio into the mix: the sources Advanced Audio Properties lists. */
export function captureAudioEnabledForMixer(source: StreamSource, platform: StreamPlatform): boolean {
  return source.kind === 'microphone'
    || source.kind === 'desktop-audio'
    || source.kind === 'application-audio'
    || source.kind === 'media'
    || (source.kind === 'camera' && source.captureAudioEnabled === true)
    || ((source.kind === 'display' || source.kind === 'window') && captureAudioModeForSource(source, platform) !== 'off')
    || (source.kind === 'ndi' && source.captureAudioEnabled !== false)
    || (source.kind === 'host-feed' && source.captureAudioEnabled === true)
    || carriesPageAudio(source);
}

export function summarizeScenes(scenes: readonly StreamScene[], platform: StreamPlatform): StreamSceneSummary[] {
  return scenes.map(({ id, name, sources }) => ({
    id, name, sources: flattenSourceNodes(sources).map((source) => ({ id: source.id, name: source.name, audio: captureAudioEnabledForMixer(source, platform) })),
  }));
}
