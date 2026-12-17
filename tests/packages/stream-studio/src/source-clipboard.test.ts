// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MAX_SOURCE_COORDINATE, type StreamSource } from '@lumacast/stream-model';
import { duplicateSource } from '../../../../packages/stream-studio/src/features/sources/source-clipboard';
import { cloneSceneSource } from '../../../../packages/stream-studio/src/shared/source-factory';
import { decodeSource } from '../../../../packages/stream-host/src/source-decoder';

describe('LumaStream source clipboard', () => {
  it('copies source settings and media references into a new editable source', () => {
    const source: StreamSource = {
      id: 'image-source', name: 'Backdrop', kind: 'image', visible: true, muted: false, volume: 1,
      transform: { x: 10, y: 20, width: 1920, height: 1080 },
      crop: { top: 2, right: 3, bottom: 4, left: 5 },
      assetId: 'f53a46ac-0bd4-4cab-8ab1-3d7c5a66f0af', assetExtension: 'png',
    };

    const copy = duplicateSource(source, 'image-source-copy');
    expect(copy.id).toBe('image-source-copy');
    expect(copy.name).toBe('Copy of Backdrop');
    expect(copy.assetId).toBe(source.assetId);
    expect(copy.transform).toEqual({ x: 50, y: 60, width: 1920, height: 1080 });
    copy.crop!.left = 99;
    expect(source.crop?.left).toBe(5);
  });

  it('keeps copied source names within the project validation limit', () => {
    const source: StreamSource = {
      id: 'text-source', name: 'a'.repeat(120), kind: 'text', visible: true, muted: false, volume: 1,
      transform: { x: 0, y: 0, width: 400, height: 100 }, text: 'Title', color: '#ffffff',
    };
    expect(duplicateSource(source, 'text-copy').name).toHaveLength(120);
  });

  it('duplicates group children with fresh IDs and moves the group contents with its bounds', () => {
    const source: StreamSource = {
      id: 'group', name: 'Overlay', kind: 'group', visible: true, muted: false, volume: 1,
      transform: { x: 10, y: 20, width: 80, height: 60 },
      children: [{
        id: 'child', name: 'Logo', kind: 'image', visible: true, muted: false, volume: 1,
        transform: { x: 10, y: 20, width: 80, height: 60 }, assetId: 'f53a46ac-0bd4-4cab-8ab1-3d7c5a66f0af', assetExtension: 'png',
      }],
    };

    const copy = duplicateSource(source, 'group-copy');
    expect(copy.children?.[0]?.id).not.toBe('child');
    expect(copy.transform).toEqual({ x: 50, y: 60, width: 80, height: 60 });
    expect(copy.children?.[0]?.transform).toEqual(copy.transform);
  });

  it('moves a boundary source inward on the positive axis and preserves the other axis', () => {
    const source: StreamSource = {
      id: 'text', name: 'Title', kind: 'text', visible: true, muted: false, volume: 1, text: 'Title',
      transform: { x: MAX_SOURCE_COORDINATE, y: -MAX_SOURCE_COORDINATE, width: 100, height: 50 },
    };
    const copy = duplicateSource(source, 'copy');
    expect(copy.transform).toEqual({ x: MAX_SOURCE_COORDINATE - 40, y: -MAX_SOURCE_COORDINATE + 40, width: 100, height: 50 });
    expect(() => decodeSource(copy)).not.toThrow();
    expect(cloneSceneSource(source).transform).toEqual(source.transform);
  });

  it('moves nested visual sources together within bounds and leaves audio-only children in place', () => {
    const common = { visible: true, muted: false, volume: 1 };
    const audio: StreamSource = {
      ...common, id: 'audio', name: 'Mic', kind: 'microphone',
      transform: { x: -MAX_SOURCE_COORDINATE, y: MAX_SOURCE_COORDINATE, width: 1, height: 1 },
    };
    const child: StreamSource = {
      ...common, id: 'visual', name: 'Color', kind: 'color',
      transform: { x: MAX_SOURCE_COORDINATE, y: MAX_SOURCE_COORDINATE, width: 20, height: 20, rotation: 15 },
    };
    const nested: StreamSource = {
      ...common, id: 'nested', name: 'Nested', kind: 'group',
      transform: { x: MAX_SOURCE_COORDINATE - 5, y: MAX_SOURCE_COORDINATE - 5, width: 25, height: 25 },
      children: [child, audio],
    };
    const group: StreamSource = {
      ...common, id: 'group', name: 'Group', kind: 'group',
      transform: { x: MAX_SOURCE_COORDINATE - 10, y: MAX_SOURCE_COORDINATE - 10, width: 30, height: 30 },
      children: [nested],
    };

    const copy = duplicateSource(group, 'copy');
    expect(copy.transform.x).toBe(group.transform.x - 40);
    expect(copy.children?.[0]?.transform.y).toBe(nested.transform.y - 40);
    expect(copy.children?.[0]?.children?.[0]?.transform).toEqual({
      ...child.transform, x: child.transform.x - 40, y: child.transform.y - 40,
    });
    expect(copy.children?.[0]?.children?.[1]?.transform).toEqual(audio.transform);
    expect(() => decodeSource(copy)).not.toThrow();
  });
});
