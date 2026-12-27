// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OUTPUT_CHANNELS, type OutputChannel } from '../../../apps/cast/renderer/contexts/output-channels/output-channels';

const channelsKey = 'lumacast.output-channels';
const activeKey = 'lumacast.active-outputs';
const screen: OutputChannel = { id: 'screen', name: 'Screen', input: 'show-program', hiddenLayers: [], destination: { kind: 'display', displayId: 'one', displayName: 'One' }, autoStart: true };
const streamNdi: OutputChannel = { ...screen, id: 'stream-ndi', input: 'stream-program', destination: { kind: 'ndi', sender: 'aux-1' } };
async function loadStore() {
  vi.resetModules();
  return (await import('../../../apps/cast/renderer/contexts/output-channels/output-channels-store')).useOutputChannelsStore.getState();
}
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('output session restoration', () => {
  it('restores window feeds while removing NDI outputs and unknown ids from the saved session', async () => {
    localStorage.setItem(channelsKey, JSON.stringify([...DEFAULT_OUTPUT_CHANNELS, screen, streamNdi]));
    sessionStorage.setItem(activeKey, JSON.stringify(['audience', 'screen', 'stream-ndi', 'missing', 12]));
    const store = await loadStore();
    expect([...store.activeIds]).toEqual(['screen']);
    expect(store.launching).toBe(false);
    expect(JSON.parse(sessionStorage.getItem(activeKey)!)).toEqual(['screen']);
    store.setActive('audience', true);
    store.setActive('unknown', true);
    expect([...((await import('../../../apps/cast/renderer/contexts/output-channels/output-channels-store')).useOutputChannelsStore.getState().activeIds)]).toEqual(['screen']);
  });

  it('starts a fresh launch after damaged session data and persists channels and feed reports', async () => {
    sessionStorage.setItem(activeKey, '{');
    const store = await loadStore();
    expect(store.launching).toBe(true);
    store.saveChannels([...DEFAULT_OUTPUT_CHANNELS, { ...screen, name: '  Screen  ' }]);
    expect(JSON.parse(localStorage.getItem(channelsKey)!).at(-1).name).toBe('Screen');
    store.setActive('screen', true);
    store.finishLaunch();
    expect(JSON.parse(sessionStorage.getItem(activeKey)!)).toEqual(['screen']);
    const fresh = await import('../../../apps/cast/renderer/contexts/output-channels/output-channels-store');
    const state = fresh.useOutputChannelsStore.getState();
    expect(state.launching).toBe(false);
    state.report('screen', { kind: 'live' });
    state.report('screen', null);
    expect(fresh.useOutputChannelsStore.getState().reports.screen).toBeUndefined();
  });

  it('keeps an output that went into Stream as a feed after the outputs are saved again', async () => {
    localStorage.setItem(channelsKey, JSON.stringify([...DEFAULT_OUTPUT_CHANNELS, { ...screen, id: 'lyrics', name: 'Lyrics', destination: { kind: 'stream' } }]));
    const store = await loadStore();
    expect(store.channels).toEqual(DEFAULT_OUTPUT_CHANNELS);
    store.saveChannels([...DEFAULT_OUTPUT_CHANNELS, screen]);
    expect((await loadStore()).savedFeeds).toEqual([{ id: 'lyrics', name: 'Lyrics', input: 'show-program', hiddenLayers: [] }]);
  });
});
