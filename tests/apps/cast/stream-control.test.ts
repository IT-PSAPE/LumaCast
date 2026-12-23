import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StudioLiveState } from '@lumacast/stream-studio';
import { registerStudioStarter, runStreamCommand, useStreamControl } from '../../../apps/cast/renderer/contexts/stream-control';

const live = { collectionId: 'c', programSceneId: 'one', channels: {}, destinationsReady: false } as unknown as StudioLiveState;
const command = { type: 'saveReplay' } as const;
let unregister = () => {};

beforeEach(() => { vi.useFakeTimers(); useStreamControl.setState({ run: null, live: null }); });
afterEach(() => { unregister(); unregister = () => {}; vi.useRealTimers(); });

it('loads the studio, waits for it and gives the command what is left of the time', async () => {
  const start = vi.fn();
  unregister = registerStudioStarter(start);
  const run = vi.fn(async () => ({ ok: true as const }));
  const build = vi.fn(() => command);
  const done = runStreamCommand(build);
  expect(start).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(build).not.toHaveBeenCalled();
  useStreamControl.setState({ run, live });
  await done;
  expect(run).toHaveBeenCalledExactlyOnceWith(command, { waitMs: 20_000 });
});

it('waits for the account settings only when a stream is started', async () => {
  unregister = registerStudioStarter(() => undefined);
  const run = vi.fn(async () => ({ ok: true as const }));
  useStreamControl.setState({ run, live });
  const start = runStreamCommand(() => ({ type: 'startChannel', channelId: 'youtube' }), { needsDestinations: true });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(run).not.toHaveBeenCalled();
  useStreamControl.setState({ live: { ...live, destinationsReady: true } });
  await start;
  expect(run).toHaveBeenCalledOnce();
});

it('gives the reason in words for somebody at this machine', async () => {
  await expect(runStreamCommand(() => command)).rejects.toThrow('Stream runs on another machine');
  unregister = registerStudioStarter(() => undefined);
  const late = expect(runStreamCommand(() => command)).rejects.toThrow('Stream could not start in time');
  await vi.advanceTimersByTimeAsync(30_000);
  await late;
  useStreamControl.setState({ run: async () => ({ ok: false, reason: 'That scene is no longer on the host' }), live });
  await expect(runStreamCommand(() => command)).rejects.toThrow(/^That scene is no longer$/);
});
