import { describe, expect, it } from 'vitest';
import { createRecoveryStateStore, decodeLiveRecoveryState } from '../../../../apps/cast/main/recovery-state';
import { createPathGrantRegistry } from '../../../../apps/cast/main/path-grants';

const live = { itemRef: { type: 'lyric', id: 'l1' }, playlistEntryId: null, slideId: 's1' } as const;

describe('recovery state store', () => {
  it('is not recovered by default and reports no live state', () => {
    const store = createRecoveryStateStore();
    store.reportLiveState(live);
    expect(store.takeRecoveryInfo()).toEqual({ recovered: false, liveState: null });
  });

  it('hands the last reported live state out once after a recovery', () => {
    const store = createRecoveryStateStore();
    store.reportLiveState(live);
    store.reportLiveState({ ...live, slideId: 's2' });
    store.markRecovered();
    expect(store.takeRecoveryInfo()).toEqual({ recovered: true, liveState: { ...live, slideId: 's2' } });
    expect(store.takeRecoveryInfo()).toEqual({ recovered: false, liveState: null });
  });

  it('reports recovered with no live state when nothing was live', () => {
    const store = createRecoveryStateStore();
    store.reportLiveState(live);
    store.reportLiveState(null);
    store.markRecovered();
    expect(store.takeRecoveryInfo()).toEqual({ recovered: true, liveState: null });
  });

  it('keeps the previous state when a report is invalid', () => {
    const store = createRecoveryStateStore();
    store.reportLiveState(live);
    expect(() => store.reportLiveState({ ...live, extra: 1 })).toThrow();
    store.markRecovered();
    expect(store.takeRecoveryInfo().liveState).toEqual(live);
  });
});

describe('decodeLiveRecoveryState', () => {
  it.each([
    ['a string', 'x'],
    ['an array', []],
    ['missing slideId', { itemRef: { type: 'lyric', id: 'a' }, playlistEntryId: null }],
    ['empty id', { itemRef: { type: 'lyric', id: '' }, playlistEntryId: null, slideId: 's' }],
    ['unknown item type', { itemRef: { type: 'overlay', id: 'a' }, playlistEntryId: null, slideId: 's' }],
    ['unknown itemRef field', { itemRef: { type: 'lyric', id: 'a', x: 1 }, playlistEntryId: null, slideId: 's' }],
    ['oversized id', { itemRef: { type: 'lyric', id: 'a'.repeat(300) }, playlistEntryId: null, slideId: 's' }],
    ['numeric playlist entry', { itemRef: { type: 'lyric', id: 'a' }, playlistEntryId: 4, slideId: 's' }],
  ])('rejects %s', (_label, value) => {
    expect(() => decodeLiveRecoveryState(value)).toThrow();
  });
});

describe('path grant registry', () => {
  it('grants by kind and normalises paths', () => {
    const grants = createPathGrantRegistry();
    grants.grant('bundle-import', '/tmp/a/../deck.cst');
    expect(grants.isGranted('bundle-import', '/tmp/deck.cst')).toBe(true);
    expect(grants.isGranted('bundle-export', '/tmp/deck.cst')).toBe(false);
    expect(() => grants.assertGranted('bundle-export', '/tmp/deck.cst')).toThrow(/not chosen/);
  });

  it('keeps only the most recent grants per kind', () => {
    const grants = createPathGrantRegistry();
    for (let i = 0; i < 20; i += 1) grants.grant('bundle-import', `/tmp/${i}.cst`);
    expect(grants.isGranted('bundle-import', '/tmp/0.cst')).toBe(false);
    expect(grants.isGranted('bundle-import', '/tmp/19.cst')).toBe(true);
  });

  it('dropped files authorise reads, never writes, and must be absolute', () => {
    const grants = createPathGrantRegistry();
    grants.grantDropped('/Users/me/in.cst');
    grants.grantDropped('relative.cst');
    expect(grants.isGranted('bundle-import', '/Users/me/in.cst')).toBe(true);
    expect(grants.isGranted('replacement-media', '/Users/me/in.cst')).toBe(true);
    expect(grants.isGranted('bundle-export', '/Users/me/in.cst')).toBe(false);
    expect(grants.isGranted('bundle-import', 'relative.cst')).toBe(false);
  });
});
