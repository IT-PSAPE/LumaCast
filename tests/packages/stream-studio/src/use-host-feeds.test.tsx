import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import type { StreamSource } from '@lumacast/stream-model';
import { useHostFeeds, type HostFeed } from '../../../../packages/stream-studio/src/features/capture/use-host-feeds';

const attachRuntime = vi.fn(async (_source: StreamSource, _stream: MediaStream) => undefined);
const stopRuntime = vi.fn();
const onStatus = vi.fn();
const source = { id: 's1', kind: 'host-feed', hostFeedId: 'audience', name: 'Audience' } as StreamSource;
const sources = [source, { id: 'cam', kind: 'camera', name: 'Camera' } as StreamSource];
const stopCopy = vi.fn();
const clone = vi.fn(() => ({ kind: 'video', stop: stopCopy }));
const picture = { getTracks: () => [{ kind: 'video', clone }] } as unknown as MediaStream;
const feed = (stream: MediaStream | null): HostFeed => ({ id: 'audience', name: 'Audience', stream, audible: true });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('MediaStream', class { constructor(readonly tracks: unknown[]) {} getTracks() { return this.tracks; } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(initial: { feeds: readonly HostFeed[]; activeIds: ReadonlySet<string> }) {
  return renderHook((props: typeof initial) => useHostFeeds({ ...props, sources, attachRuntime, stopRuntime, onStatus }), { initialProps: initial });
}
const active = new Set(['s1', 'cam']);

describe('useHostFeeds', () => {
  it('gives a source in use its own copy of the picture once, and takes it away when the feed stops', () => {
    const feeds = [feed(picture)];
    const view = mount({ feeds, activeIds: active });
    expect(attachRuntime).toHaveBeenCalledOnce();
    expect(attachRuntime.mock.calls[0]![0]).toBe(source);
    expect(clone).toHaveBeenCalledOnce();
    expect(onStatus).toHaveBeenLastCalledWith('s1', { state: 'ready' });

    view.rerender({ feeds: [...feeds], activeIds: new Set(active) });
    expect(attachRuntime).toHaveBeenCalledOnce();

    expect(stopCopy).not.toHaveBeenCalled();
    view.rerender({ feeds: [feed(null)], activeIds: active });
    expect(stopCopy).toHaveBeenCalledOnce();
    expect(stopRuntime).toHaveBeenCalledExactlyOnceWith('s1');
    expect(onStatus).toHaveBeenLastCalledWith('s1', { state: 'unavailable', message: '“Audience” is off.' });
  });

  it('attaches nothing for a source no scene is using, and says when its output was removed', () => {
    const view = mount({ feeds: [feed(picture)], activeIds: new Set(['cam']) });
    expect(attachRuntime).not.toHaveBeenCalled();
    view.rerender({ feeds: [], activeIds: active });
    expect(onStatus).toHaveBeenLastCalledWith('s1', { state: 'unavailable', message: 'This output was removed.' });
  });

  it('lets go of the picture when Stream closes', () => {
    mount({ feeds: [feed(picture)], activeIds: active }).unmount();
    expect(stopRuntime).toHaveBeenCalledExactlyOnceWith('s1');
  });
});
