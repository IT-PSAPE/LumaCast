import { describe, expect, it } from 'vitest';
import { PreviewStore } from '../../../../apps/flux/main/preview-store';

const bytes = (n: number) => Buffer.alloc(n, 1);

describe('PreviewStore', () => {
  it('keeps only the newest frames', () => {
    const store = new PreviewStore({ maxFrames: 2, maxSlots: 2, maxBytes: 1e9 });
    const [a, b, c] = [store.put(bytes(1)), store.put(bytes(1)), store.put(bytes(1))];
    expect(store.get(a!)).toBeUndefined();
    expect(store.get(b!)).toBeDefined();
    expect(store.get(c!)).toBeDefined();
  });

  it('keeps a slotted frame valid while ordinary frames churn, and replaces it per slot', () => {
    const store = new PreviewStore({ maxFrames: 1, maxSlots: 2, maxBytes: 1e9 });
    const original = store.put(bytes(1), 'original:p1');
    for (let i = 0; i < 5; i++) store.put(bytes(1));
    expect(store.get(original)).toBeDefined();
    const replaced = store.put(bytes(2), 'original:p1');
    expect(store.get(original)).toBeUndefined();
    expect(store.get(replaced)?.length).toBe(2);
  });

  it('enforces the byte cap but always keeps the newest frame', () => {
    const store = new PreviewStore({ maxFrames: 10, maxSlots: 10, maxBytes: 100 });
    const first = store.put(bytes(60));
    const second = store.put(bytes(60));
    expect(store.get(first)).toBeUndefined();
    expect(store.get(second)).toBeDefined();
    const huge = store.put(bytes(500));
    expect(store.get(huge)).toBeDefined();
    expect(store.size).toBe(1);
    expect(store.byteLength).toBe(500);
  });

  it('does not resolve unknown tokens', () => {
    expect(new PreviewStore().get('nope')).toBeUndefined();
  });
});
