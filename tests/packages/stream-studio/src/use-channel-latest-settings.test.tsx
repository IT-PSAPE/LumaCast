import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createDefaultStreamServiceSettings, type StreamAPI, type StreamServiceSettings, type ZoomMeeting } from '@lumacast/stream-model';
import { useYouTubeChannel } from '../../../../packages/stream-studio/src/features/channels/use-youtube-channel';
import { useZoomChannel } from '../../../../packages/stream-studio/src/features/channels/use-zoom-channel';

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const STOPPED = { state: 'stopped' } as const;

function withYoutube(patch: Partial<StreamServiceSettings['youtube']>): StreamServiceSettings {
  const base = createDefaultStreamServiceSettings();
  return { ...base, service: 'youtube', youtube: { ...base.youtube, broadcastId: 'b1', ...patch } };
}

function withZoom(patch: Partial<StreamServiceSettings['zoom']>): StreamServiceSettings {
  const base = createDefaultStreamServiceSettings();
  return { ...base, zoom: { ...base.zoom, ...patch } };
}

describe('YouTube channel edits that span an awaited call', () => {
  function setup(api: Partial<StreamAPI>) {
    const onChange = vi.fn();
    const fullApi = { getYouTubeAccount: vi.fn().mockResolvedValue(null), listYouTubeBroadcasts: vi.fn().mockResolvedValue([]), getYouTubeLiveDetails: vi.fn(), ...api } as unknown as StreamAPI;
    const hook = renderHook(({ settings }) => useYouTubeChannel({ api: fullApi, settings, onChange, status: STOPPED, outputActive: false }), { initialProps: { settings: withYoutube({ title: 'Before' }) } });
    return { onChange, ...hook };
  }

  it('keeps a title edited while the account was disconnecting', async () => {
    const disconnect = deferred<void>();
    const { result, rerender, onChange } = setup({ disconnectYouTubeAccount: vi.fn(() => disconnect.promise) });
    let pending!: Promise<void>;
    act(() => { pending = result.current.disconnectAccount(); });
    rerender({ settings: withYoutube({ title: 'Edited meanwhile' }) });
    await act(async () => { disconnect.resolve(); await pending; });

    const next = onChange.mock.calls.at(-1)![0] as StreamServiceSettings;
    expect(next.youtube.title).toBe('Edited meanwhile');
    expect(next.youtube.broadcastId).toBe('');
  });

  it('keeps a title edited while a stream was being created', async () => {
    const created = deferred<unknown>();
    const { result, rerender, onChange } = setup({ createYouTubeBroadcast: vi.fn(() => created.promise) as never });
    let pending!: Promise<void>;
    act(() => { pending = result.current.createStream({ title: 'New', description: '', privacy: 'unlisted', scheduledStartTime: '', broadcastId: '' }); });
    rerender({ settings: { ...withYoutube({}), customServer: 'rtmp://edited.example/app' } });
    await act(async () => { created.resolve({ id: 'b2', title: 'New', description: '', scheduledStartTime: '', status: 'upcoming', privacy: 'unlisted', thumbnailUrl: '' }); await pending; });

    const next = onChange.mock.calls.at(-1)![0] as StreamServiceSettings;
    expect(next.youtube.broadcastId).toBe('b2');
    expect(next.customServer).toBe('rtmp://edited.example/app');
  });
});

describe('Zoom channel edits that span an awaited call', () => {
  it('keeps a custom server edited while the account was disconnecting', async () => {
    const disconnect = deferred<void>();
    const onChange = vi.fn();
    const api = { getZoomAccount: vi.fn().mockResolvedValue(null), listZoomMeetings: vi.fn().mockResolvedValue([]), disconnectZoomAccount: vi.fn(() => disconnect.promise) } as unknown as StreamAPI;
    const { result, rerender } = renderHook(({ settings }) => useZoomChannel({ api, settings, onChange, status: STOPPED }), { initialProps: { settings: withZoom({ selectedMeetingId: 'm1' }) } });
    let pending!: Promise<void>;
    act(() => { pending = result.current.disconnectAccount(); });
    rerender({ settings: { ...withZoom({ selectedMeetingId: 'm1' }), customServer: 'rtmp://edited.example/app' } });
    await act(async () => { disconnect.resolve(); await pending; });

    const next = onChange.mock.calls.at(-1)![0] as StreamServiceSettings;
    expect(next.customServer).toBe('rtmp://edited.example/app');
    expect(next.zoom.selectedMeetingId).toBe('');
  });

  it('keeps a custom server edited while a meeting was being created', async () => {
    const created = deferred<ZoomMeeting>();
    const onChange = vi.fn();
    const api = { getZoomAccount: vi.fn().mockResolvedValue({ id: 'a' }), listZoomMeetings: vi.fn().mockResolvedValue([]), createZoomMeeting: vi.fn(() => created.promise) } as unknown as StreamAPI;
    const initial = withZoom({});
    const { result, rerender } = renderHook(({ settings }) => useZoomChannel({ api, settings, onChange, status: STOPPED }), { initialProps: { settings: initial } });
    await act(async () => { await Promise.resolve(); });
    let pending!: Promise<void>;
    act(() => { pending = result.current.createMeeting(initial.zoom); });
    rerender({ settings: { ...initial, customServer: 'rtmp://edited.example/app' } });
    await act(async () => { created.resolve({ id: 'm9', topic: 'T', startTime: '2026-01-01T00:00:00Z', durationMinutes: 30 } as ZoomMeeting); await pending; });

    const next = onChange.mock.calls.at(-1)![0] as StreamServiceSettings;
    expect(next.customServer).toBe('rtmp://edited.example/app');
    expect(next.zoom.selectedMeetingId).toBe('m9');
  });
});
