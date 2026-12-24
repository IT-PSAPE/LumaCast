import { flattenSourceNodes, MAX_SOURCE_COORDINATE, type StreamSource } from '@lumacast/stream-model';

function isAudioOnly(source: StreamSource): boolean {
  return source.kind === 'microphone' || source.kind === 'desktop-audio' || source.kind === 'application-audio'
    || (source.kind === 'media' && source.mediaKind === 'audio');
}

/** Prefer a visible offset while keeping every source in the group within the project limits. */
function copyOffset(sources: readonly StreamSource[], axis: 'x' | 'y'): number {
  let minimum = -Infinity;
  let maximum = Infinity;
  for (const source of sources) {
    minimum = Math.max(minimum, -MAX_SOURCE_COORDINATE - source.transform[axis]);
    maximum = Math.min(maximum, MAX_SOURCE_COORDINATE - source.transform[axis]);
  }
  if (maximum >= 40) return 40;
  if (minimum <= -40) return -40;
  return maximum > 0 ? maximum : minimum < 0 ? minimum : 0;
}

/** `offset` places the copy exactly; without one it lands beside the original. */
export function duplicateSource(source: StreamSource, id: string = crypto.randomUUID(), offset?: { x: number; y: number }): StreamSource {
  const copy = structuredClone(source);
  const regenerateIds = (item: StreamSource, nextId: string): StreamSource => {
    const { captureResourceId: _captureResourceId, ...independentSource } = item;
    return {
      ...independentSource,
      id: nextId,
      ...(item.kind === 'group' ? { children: (item.children ?? []).map((child) => regenerateIds(child, crypto.randomUUID())) } : {}),
    };
  };
  const duplicated = regenerateIds(copy, id);
  // Group children use scene coordinates. Audio-only children have no canvas placement.
  const positioned = flattenSourceNodes([duplicated]).filter((item) => item === duplicated || !isAudioOnly(item));
  const dx = offset?.x ?? copyOffset(positioned, 'x');
  const dy = offset?.y ?? copyOffset(positioned, 'y');
  const moveCopy = (item: StreamSource): StreamSource => {
    const positioned = item === duplicated || !isAudioOnly(item);
    return {
      ...item,
      ...(positioned ? { transform: {
        ...item.transform,
        x: Math.max(-MAX_SOURCE_COORDINATE, Math.min(MAX_SOURCE_COORDINATE, item.transform.x + dx)),
        y: Math.max(-MAX_SOURCE_COORDINATE, Math.min(MAX_SOURCE_COORDINATE, item.transform.y + dy)),
      } } : {}),
      ...(item.kind === 'group' ? { children: (item.children ?? []).map(moveCopy) } : {}),
    };
  };
  return {
    ...moveCopy(duplicated),
    name: `Copy of ${source.name}`.slice(0, 120),
  };
}
