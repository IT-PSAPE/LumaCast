import { describe, expect, it } from 'vitest';
import type { StreamScene, StreamSource } from '@lumacast/stream-model';
import {
  collectLibrarySources, findPlacementInScene, groupLibrarySources, sourceGroupOf,
} from '../../../../packages/stream-studio/src/library/source-library-model';

function source(id: string, kind: StreamSource['kind'], name: string, extra: Partial<StreamSource> = {}): StreamSource {
  return { id, name, kind, visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 1, height: 1 }, ...extra };
}
const scene = (id: string, sources: StreamSource[]): StreamScene => ({ id, name: id, sources });

describe('sourceGroupOf', () => {
  it.each([
    [source('a', 'camera', 'Cam'), 'cameras'],
    [source('a', 'ndi', 'LumaCast Audience'), 'ndi'],
    [source('a', 'host-feed', 'Audience', { hostFeedId: 'audience' }), 'outputs'],
    [source('a', 'image', 'Logo'), 'media'],
    [source('a', 'text', 'Lower third'), 'media'],
    [source('a', 'media', 'Intro', { mediaKind: 'video' }), 'media'],
    [source('a', 'media', 'Bed', { mediaKind: 'audio' }), 'audio'],
    [source('a', 'microphone', 'Mic'), 'audio'],
    [source('a', 'display', 'Screen'), 'other'],
  ] as const)('puts %# in %s', (item, group) => expect(sourceGroupOf(item)).toBe(group));
});

describe('collectLibrarySources', () => {
  it('lists each camera, file and graphic once however many scenes place it, opening groups and leaving out scene references', () => {
    const wideInA = source('wide-a', 'camera', 'Wide', { captureResourceId: 'cam-1' });
    const wideInB = source('wide-b', 'camera', 'Wide', { captureResourceId: 'cam-1' });
    const logoA = source('logo-a', 'image', 'Logo', { assetId: 'asset-1' });
    const logoB = source('logo-b', 'image', 'Logo copy', { assetId: 'asset-1' });
    const entries = collectLibrarySources([
      scene('s1', [wideInA, source('g', 'group', 'Group', { children: [logoA] }), source('ref', 'scene', 'Ref', { referencedSceneId: 's2' })]),
      scene('s2', [wideInB, logoB, source('t', 'text', 'Title')]),
    ]);
    expect(entries.map((entry) => [entry.source.id, entry.sceneId])).toEqual([['wide-a', 's1'], ['logo-a', 's1'], ['t', 's2']]);
  });

  it('finds the placement of a library source inside another scene', () => {
    const [entry] = collectLibrarySources([scene('s1', [source('wide-a', 'camera', 'Wide', { captureResourceId: 'cam-1' })])]);
    const other = scene('s2', [source('wide-b', 'camera', 'Wide', { captureResourceId: 'cam-1' })]);
    expect(findPlacementInScene(other, entry!)?.id).toBe('wide-b');
    expect(findPlacementInScene(scene('s3', []), entry!)).toBeNull();
  });
});

describe('groupLibrarySources', () => {
  const entries = collectLibrarySources([scene('s1', [
    source('c1', 'camera', 'Wide', { captureResourceId: 'c1' }),
    source('c2', 'camera', 'Speaker', { captureResourceId: 'c2' }),
    source('n1', 'ndi', 'LumaCast Audience', { captureResourceId: 'n1' }),
    source('m1', 'microphone', 'Speaker mic', { captureResourceId: 'm1' }),
  ])]);

  it('groups in a fixed order and leaves empty groups out', () => {
    expect(groupLibrarySources(entries).map((group) => [group.label, group.entries.length])).toEqual([['Cameras', 2], ['NDI', 1], ['Audio', 1]]);
  });

  it('searches names without regard to case, across groups', () => {
    const groups = groupLibrarySources(entries, '  SPEAKER ');
    expect(groups.map((group) => [group.id, group.entries.map((entry) => entry.source.name)])).toEqual([['cameras', ['Speaker']], ['audio', ['Speaker mic']]]);
    expect(groupLibrarySources(entries, 'nothing')).toEqual([]);
  });
});
