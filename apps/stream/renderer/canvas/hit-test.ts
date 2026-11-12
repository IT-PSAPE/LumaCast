import { type StreamScene, type StreamSource } from '../../shared/desktop-api';
import { sourceContainsPoint } from '../source/source-transform';

export function hitTestSource(scene: StreamScene, x: number, y: number): StreamSource | null {
  const isAudioOnly = (source: StreamSource) => source.kind === 'microphone' || source.kind === 'desktop-audio' || source.kind === 'application-audio'
    || (source.kind === 'media' && source.mediaKind === 'audio');
  const containsPoint = (source: StreamSource) => source.kind === 'group'
    ? x >= source.transform.x && x <= source.transform.x + source.transform.width
      && y >= source.transform.y && y <= source.transform.y + source.transform.height
    : sourceContainsPoint(source.transform, x, y);
  const hitTestSiblings = (sources: readonly StreamSource[]): StreamSource | null => {
    for (const source of [...sources].reverse()) {
      if (!source.visible || isAudioOnly(source) || !containsPoint(source)) continue;
      if (source.kind === 'group') {
        const childHit = hitTestSiblings(source.children ?? []);
        if (childHit) return childHit;
      }
      return source;
    }
    return null;
  };

  return hitTestSiblings(scene.sources);
}
