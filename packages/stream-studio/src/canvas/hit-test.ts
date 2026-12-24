import { type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { sourceContainsPoint } from '../source/source-transform';

/** The visible sources at a canvas point, front to back. A group follows its children. */
export function hitTestSources(scene: StreamScene, x: number, y: number): StreamSource[] {
  const isAudioOnly = (source: StreamSource) => source.kind === 'microphone' || source.kind === 'desktop-audio' || source.kind === 'application-audio'
    || (source.kind === 'media' && source.mediaKind === 'audio');
  const containsPoint = (source: StreamSource) => source.kind === 'group'
    ? x >= source.transform.x && x <= source.transform.x + source.transform.width
      && y >= source.transform.y && y <= source.transform.y + source.transform.height
    : sourceContainsPoint(source.transform, x, y);
  const hitTestSiblings = (sources: readonly StreamSource[]): StreamSource[] => [...sources].reverse().flatMap((source) =>
    !source.visible || isAudioOnly(source) || !containsPoint(source) ? []
      : [...(source.kind === 'group' ? hitTestSiblings(source.children ?? []) : []), source]);
  return hitTestSiblings(scene.sources);
}

export function hitTestSource(scene: StreamScene, x: number, y: number): StreamSource | null {
  return hitTestSources(scene, x, y)[0] ?? null;
}
