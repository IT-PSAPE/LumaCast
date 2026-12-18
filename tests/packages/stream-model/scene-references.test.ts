import { expect, it } from 'vitest';
import { canReferenceScene, getSceneReferenceValidationError, getVisibleSourceIdsForScenes, type StreamSource } from '@lumacast/stream-model';

function source(id: string, target?: string, visible = true): StreamSource {
  return { id, name: id, kind: target ? 'scene' : 'color', visible, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 10, height: 10 }, ...(target ? { referencedSceneId: target } : {}) };
}

it('rejects cycles and missing targets while allowing independent scene references', () => {
  const scenes = [
    { id: 'a', name: 'A', sources: [source('to-b', 'b')] },
    { id: 'b', name: 'B', sources: [] },
    { id: 'c', name: 'C', sources: [] },
  ];
  expect(canReferenceScene(scenes, 'b', 'a')).toBe(false);
  expect(canReferenceScene(scenes, 'b', 'c')).toBe(true);
  expect(getSceneReferenceValidationError([...scenes, { id: 'd', name: 'D', sources: [source('broken', 'missing')] }]))
    .toMatch(/does not exist.*broken/);
});

it('includes only visible descendants of visible scene references', () => {
  const scenes = [
    { id: 'a', name: 'A', sources: [source('to-b', 'b'), source('hidden-ref', 'c', false)] },
    { id: 'b', name: 'B', sources: [source('visible'), source('hidden', undefined, false)] },
    { id: 'c', name: 'C', sources: [source('unreachable')] },
  ];
  expect([...getVisibleSourceIdsForScenes(scenes, ['a'])]).toEqual(['to-b', 'visible']);
});
