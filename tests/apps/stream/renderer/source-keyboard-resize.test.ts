import { describe, expect, it } from 'vitest';
import { MIN_KEYBOARD_RESIZE_SIZE, resizeSourceSelection } from '../../../../apps/stream/renderer/source/source-selection';
import type { StreamSource } from '../../../../apps/stream/shared/desktop-api';

function image(id: string, overrides: Partial<StreamSource> = {}): StreamSource {
  return { id, name: id, kind: 'image', visible: true, locked: false, muted: false, volume: 1, transform: { x: 0, y: 0, width: 100, height: 50 }, assetId: id, assetExtension: 'png', ...overrides } as StreamSource;
}

describe('resizeSourceSelection', () => {
  it('grows width/height of selected sources and keeps the top-left anchor', () => {
    const [a, b] = resizeSourceSelection([image('a'), image('b')], ['a'], 10, 5);
    expect(a!.transform).toEqual({ x: 0, y: 0, width: 110, height: 55 });
    expect(b!.transform.width).toBe(100);
  });

  it('never shrinks below the minimum', () => {
    const [a] = resizeSourceSelection([image('a')], ['a'], -500, -500);
    expect(a!.transform).toMatchObject({ width: MIN_KEYBOARD_RESIZE_SIZE, height: MIN_KEYBOARD_RESIZE_SIZE });
  });

  it('skips locked and hidden sources and returns the same objects when nothing changes', () => {
    const locked = image('l', { locked: true });
    const hidden = image('h', { visible: false });
    const result = resizeSourceSelection([locked, hidden], ['l', 'h'], 10, 0);
    expect(result[0]).toBe(locked);
    expect(result[1]).toBe(hidden);
  });

  it('resizes descendants of a selected group and refits the group bounds, but not locked descendants', () => {
    const group = { ...image('g'), kind: 'group', children: [image('c1'), image('c2', { locked: true })] } as unknown as StreamSource;
    const [result] = resizeSourceSelection([group], ['g'], 20, 0);
    const children = (result as StreamSource & { children: StreamSource[] }).children;
    expect(children[0]!.transform.width).toBe(120);
    expect(children[1]!.transform.width).toBe(100);
  });

  it('is a no-op for a zero delta or empty selection', () => {
    const a = image('a');
    expect(resizeSourceSelection([a], ['a'], 0, 0)[0]).toBe(a);
    expect(resizeSourceSelection([a], [], 5, 5)[0]).toBe(a);
  });
});
