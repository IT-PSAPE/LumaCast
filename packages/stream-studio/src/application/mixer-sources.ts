import { captureAudioModeForSource, type StreamPlatform, type StreamSource } from '@lumacast/stream-model';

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
    || (source.kind === 'browser' && source.browserAudioEnabled === true);
}
