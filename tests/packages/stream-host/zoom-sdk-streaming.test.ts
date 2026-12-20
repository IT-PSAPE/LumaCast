import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type StreamOutputSettings, type StreamRuntimeStatus } from '@lumacast/stream-model';
import { ZoomSdkStreaming } from '../../../packages/stream-host/src/zoom-sdk-streaming';
import type { ZoomLiveService } from '../../../packages/stream-host/src/zoom-live';

vi.mock('electron', () => ({
  app: {},
  MessageChannelMain: class {
    port1 = Object.assign(new EventEmitter(), { start: vi.fn(), close: vi.fn(), postMessage: vi.fn() });
    port2 = { close: vi.fn() };
  },
}));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function setup() {
  const statuses: StreamRuntimeStatus[] = [];
  const contents = {
    isDestroyed: () => false, postMessage: vi.fn(),
    send: (channel: string, status: StreamRuntimeStatus) => {
      expect(channel).toBe(IPC_CHANNELS.streamStatus);
      statuses.push(status);
    },
  };
  const service = {
    getAccount: async () => ({ userId: 'host', displayName: 'Operator' }),
    getSdkPublicAppKey: () => 'key', getZak: async () => 'test-zak',
  };
  const output = new ZoomSdkStreaming(service as unknown as ZoomLiveService,
    () => contents as unknown as WebContents, { developmentAddonDirectory: '/unused' });
  let dispatch!: (event: { state: string; message: string }) => void;
  const ok = { ok: true, message: '' };
  const addon = {
    initialize: (_key: string, listener: typeof dispatch) => { dispatch = listener; return ok; },
    startMeeting: vi.fn(() => ok), startProductionStudio: vi.fn(() => ok),
    spotlightProductionFeed: vi.fn(() => 'applied'), stop: vi.fn(),
  };
  vi.spyOn(output as unknown as { loadAddon(): typeof addon }, 'loadAddon').mockReturnValue(addon);
  const id = await output.start('123456789', { width: 1280, height: 720 } as StreamOutputSettings);
  const event = (state: string) => dispatch({ state, message: '' });
  event('authenticated');
  event('meeting');
  event('production-studio-starting');
  expect(addon.startProductionStudio).toHaveBeenCalledWith(1280, 720);
  expect(addon.spotlightProductionFeed).not.toHaveBeenCalled();
  return { id, output, event, addon, statuses, latest: () => statuses.at(-1) };
}

it('goes live before requesting the Production Studio spotlight and ignores repeated callbacks', async () => {
  const { id, output, event, addon, latest } = await setup();
  addon.spotlightProductionFeed.mockImplementation(() => {
    expect(latest()?.state).toBe('live');
    return 'applied';
  });
  event('production-studio');
  event('production-studio-starting');
  event('meeting-connecting');
  event('production-studio');
  vi.advanceTimersByTime(60_000);
  expect(addon.spotlightProductionFeed).toHaveBeenCalledOnce();
  expect(latest()).toMatchObject({ outputId: 'zoom', state: 'live' });
  expect(latest()?.zoomSpotlightWarning).toBeUndefined();
  output.stop(id);
  expect(addon.stop).toHaveBeenCalledOnce();
  expect(latest()?.state).toBe('stopped');
});

it('waits for the feed and late attendees, then clears the warning without changing the live state', async () => {
  const { event, addon, output, statuses, latest } = await setup();
  addon.spotlightProductionFeed.mockReturnValueOnce('waiting-for-video')
    .mockReturnValueOnce('waiting-for-participants').mockReturnValueOnce('waiting-for-participants');
  event('production-studio');
  expect(latest()?.state).toBe('live');
  vi.advanceTimersByTime(1000);
  expect(latest()?.zoomSpotlightWarning).toMatch(/more participants/);
  const count = statuses.length;
  vi.advanceTimersByTime(5000);
  expect(statuses).toHaveLength(count);
  vi.advanceTimersByTime(60_000);
  expect(addon.spotlightProductionFeed).toHaveBeenCalledTimes(4);
  expect(latest()?.zoomSpotlightWarning).toBeUndefined();
  expect(statuses.slice(count - 1).every(status => status.state === 'live')).toBe(true);
  expect(output.isActive).toBe(true);
  output.stopAll();
});

it.each([
  ['no-privilege', /host or co-host/], ['limit-reached', /limit/], ['failed', /still live/], ['throw', /still live/],
] as const)('keeps the session live on %s with a safe warning', async (result, expected) => {
  const { event, addon, output, latest } = await setup();
  addon.spotlightProductionFeed.mockImplementation(() => {
    if (result === 'throw') throw new Error('sensitive SDK diagnostic');
    return result;
  });
  event('production-studio');
  vi.advanceTimersByTime(60_000);
  expect(latest()?.state).toBe('live');
  expect(latest()?.zoomSpotlightWarning).toMatch(expected);
  expect(latest()?.zoomSpotlightWarning).not.toContain('sensitive');
  expect(addon.spotlightProductionFeed).toHaveBeenCalledOnce();
  expect(addon.stop).not.toHaveBeenCalled();
  output.stopAll();
});

it('bounds the wait for a missing feed without failing the output', async () => {
  const { event, addon, output, latest } = await setup();
  addon.spotlightProductionFeed.mockReturnValue('waiting-for-video');
  event('production-studio');
  vi.advanceTimersByTime(60_000);
  expect(latest()?.state).toBe('live');
  expect(latest()?.zoomSpotlightWarning).toMatch(/still live/);
  expect(vi.getTimerCount()).toBe(0);
  output.stopAll();
});

it.each(['stop', 'meeting-ended', 'production-studio-stopped'])('cancels retries on %s and ignores late callbacks', async (action) => {
  const { event, addon, output, id, latest } = await setup();
  addon.spotlightProductionFeed.mockReturnValue('waiting-for-participants');
  event('production-studio');
  if (action === 'stop') output.stop(id);
  else event(action);
  expect(vi.getTimerCount()).toBe(0);
  event('production-studio');
  vi.advanceTimersByTime(60_000);
  expect(addon.spotlightProductionFeed).toHaveBeenCalledOnce();
  expect(output.isActive).toBe(false);
  expect(latest()?.state).toBe(action === 'production-studio-stopped' ? 'error' : 'stopped');
  expect(latest()?.zoomSpotlightWarning).toBeUndefined();
});
