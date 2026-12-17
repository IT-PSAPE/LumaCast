import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { StreamSource } from '@lumacast/stream-model';
import { useHostFeeds, type HostFeed } from '../../../../packages/stream-studio/src/features/capture/use-host-feeds';

const attachRuntime = vi.fn(async (_source: StreamSource, _stream: MediaStream): Promise<void> => undefined);
const stopHostFeedRuntime = vi.fn();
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
  return renderHook((props: typeof initial) => useHostFeeds({ ...props, scopeKey: 'workspace-a', sources, attachRuntime, stopHostFeedRuntime, onStatus }), { initialProps: initial });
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
    expect(stopHostFeedRuntime).toHaveBeenCalledExactlyOnceWith('s1', attachRuntime.mock.calls[0]![1]);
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
    expect(stopHostFeedRuntime).toHaveBeenCalledExactlyOnceWith('s1', attachRuntime.mock.calls[0]![1]);
  });

  it('replaces the owned copy after an off/on cycle or a changed feed', () => {
    const view = mount({ feeds: [feed(picture)], activeIds: active });
    const firstCopy = attachRuntime.mock.calls[0]![1];
    view.rerender({ feeds: [feed(null)], activeIds: active });
    view.rerender({ feeds: [feed(picture)], activeIds: active });
    const secondCopy = attachRuntime.mock.calls[1]![1];
    expect(secondCopy).not.toBe(firstCopy);
    const replacement = { getTracks: () => [{ clone }] } as unknown as MediaStream;
    view.rerender({ feeds: [feed(replacement)], activeIds: active });
    expect(stopHostFeedRuntime).toHaveBeenNthCalledWith(1, 's1', firstCopy);
    expect(stopHostFeedRuntime).toHaveBeenNthCalledWith(2, 's1', secondCopy);
    expect(attachRuntime).toHaveBeenCalledTimes(3);
  });

  it('ignores a late attachment failure after a replacement has taken ownership', async () => {
    let reject!: (error: Error) => void;
    attachRuntime.mockReturnValueOnce(new Promise<void>((_resolve, rejectPromise) => { reject = rejectPromise; }));
    const view = mount({ feeds: [feed(picture)], activeIds: active });
    view.rerender({ feeds: [feed(null)], activeIds: active });
    view.rerender({ feeds: [feed(picture)], activeIds: active });
    await act(async () => { reject(new Error('Old connection failed')); });
    expect(stopHostFeedRuntime).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenLastCalledWith('s1', { state: 'ready' });
  });

  it('releases a failed attachment and reports the failure', async () => {
    attachRuntime.mockRejectedValueOnce(new Error('Connection failed'));
    mount({ feeds: [feed(picture)], activeIds: active });
    await waitFor(() => expect(onStatus).toHaveBeenLastCalledWith('s1', { state: 'unavailable', message: 'Connection failed' }));
    expect(stopHostFeedRuntime).toHaveBeenCalledExactlyOnceWith('s1', attachRuntime.mock.calls[0]![1]);
  });
});
