import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.resetModules();
});

it('restores only window-drawn outputs and never marks a native sender active in the window', async () => {
  window.localStorage.setItem('lumacast.output-channels', JSON.stringify([
    { id: 'audience', name: 'Audience', input: 'show-program', hiddenLayers: [], destination: { kind: 'ndi', sender: 'audience' }, autoStart: true },
    { id: 'stage', name: 'Stage', input: 'show-stage', hiddenLayers: [], destination: { kind: 'display', displayId: '5', displayName: 'Projector' }, autoStart: true },
    { id: 'stream', name: 'Stream output', input: 'stream-program', hiddenLayers: [], destination: { kind: 'ndi', sender: 'aux-1' }, autoStart: true },
    { id: 'feed', name: 'Show feed', input: 'show-program', hiddenLayers: [], destination: { kind: 'stream' }, autoStart: true },
  ]));
  window.sessionStorage.setItem('lumacast.active-outputs', JSON.stringify(['audience', 'stage', 'stream', 'feed', 'removed']));
  const { useOutputChannelsStore } = await import('../../../../../../apps/cast/renderer/contexts/output-channels/output-channels-store');
  const store = () => useOutputChannelsStore.getState();
  expect([...store().activeIds]).toEqual(['stage', 'feed']);
  expect(window.sessionStorage.getItem('lumacast.active-outputs')).toBe('["stage","feed"]');
  expect(store().launching).toBe(false);
  store().setActive('audience', true);
  store().setActive('removed', true);
  expect([...store().activeIds]).toEqual(['stage', 'feed']);
  store().setActive('stage', false);
  expect(window.sessionStorage.getItem('lumacast.active-outputs')).toBe('["feed"]');
  store().setActive('stream', true);
  expect([...store().activeIds]).toEqual(['feed', 'stream']);
});
