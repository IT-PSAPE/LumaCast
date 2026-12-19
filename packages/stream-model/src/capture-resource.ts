import type { SourceKind } from './desktop-api';

/** Sources whose input can be shared by several scene occurrences. */
export function isCaptureResource(kind: SourceKind): boolean {
  return kind === 'camera' || kind === 'microphone' || kind === 'display' || kind === 'window'
    || kind === 'desktop-audio' || kind === 'application-audio' || kind === 'ndi' || kind === 'host-feed';
}
