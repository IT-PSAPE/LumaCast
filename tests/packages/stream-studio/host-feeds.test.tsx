// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StreamSource } from '../../../packages/stream-model/src/index';
import { useHostFeeds, type HostFeed } from '../../../packages/stream-studio/src/features/capture/use-host-feeds';

class TestStream {
  constructor(private readonly tracks: MediaStreamTrack[]) {}
  getTracks() { return this.tracks; }
}
const track = () => ({ readyState: 'live', stop: vi.fn(), clone: () => track() }) as unknown as MediaStreamTrack;
const source = (id: string, hostFeedId?: string) => ({ id, kind: 'host-feed', hostFeedId }) as StreamSource;
const feed = (patch: Partial<HostFeed> = {}): HostFeed => ({ id: 'program', name: 'Show – Program', stream: null, audible: true, offered: true, ...patch });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('asks only for the feeds that sources in use show, and says what each source is waiting for', () => {
  vi.stubGlobal('MediaStream', TestStream);
  const onStatus = vi.fn();
  const onWanted = vi.fn();
  const attachRuntime = vi.fn(async () => undefined);
  const base = { scopeKey: 'workspace', attachRuntime, stopHostFeedRuntime: vi.fn(), onStatus, onWanted, sources: [source('a', 'program'), source('b', 'program'), source('c', 'removed'), source('d', 'stage')] };
  const hook = renderHook((props: { feeds: HostFeed[]; activeIds: ReadonlySet<string> }) => useHostFeeds({ ...base, ...props }), {
    initialProps: { feeds: [feed()], activeIds: new Set(['a', 'b', 'c']) },
  });
  expect(onWanted.mock.lastCall).toEqual([['program', 'removed']]);
  expect(onStatus).toHaveBeenCalledWith('a', { state: 'starting' });
  expect(onStatus).toHaveBeenCalledWith('c', { state: 'unavailable', message: 'This source is no longer available.' });

  const stream = new TestStream([track()]) as unknown as MediaStream;
  hook.rerender({ feeds: [feed({ stream, warning: 'No sound' })], activeIds: new Set(['a', 'b', 'c']) });
  expect(onWanted).toHaveBeenCalledTimes(1);
  expect(attachRuntime).toHaveBeenCalledTimes(2);
  expect(onStatus).toHaveBeenLastCalledWith('c', expect.objectContaining({ state: 'unavailable' }));
  expect(onStatus).toHaveBeenCalledWith('a', { state: 'warning', message: 'No sound' });
  hook.rerender({ feeds: [feed({ stream })], activeIds: new Set(['a']) });
  expect(onWanted.mock.lastCall).toEqual([['program']]);
  expect(onStatus).toHaveBeenLastCalledWith('a', { state: 'ready' });
  hook.unmount();
  expect(onWanted.mock.lastCall).toEqual([[]]);
});
