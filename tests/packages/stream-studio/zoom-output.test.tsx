// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useZoomOutput, type OutputTracking, type ZoomOutputParams } from '../../../packages/stream-studio/src/features/streaming/zoom-output';

const media = vi.hoisted(() => ({ waitForPort: vi.fn(), post: vi.fn(), discard: vi.fn() }));
vi.mock('../../../packages/stream-studio/src/features/streaming/zoom-media-port', () => ({
  waitForZoomMediaPort: media.waitForPort,
  postZoomMediaMessage: media.post,
  discardZoomMediaPort: media.discard,
}));

class Frame {
  format = 'RGBA';
  allocationSize() { return 16; }
  async copyTo(bytes: Uint8Array) {
    bytes.set([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
    return [{ offset: 0, stride: 8 }];
  }
  close() {}
}

const node = { connect: vi.fn(), disconnect: vi.fn(), port: { onmessage: null, postMessage: vi.fn(), close: vi.fn() } };
class Worklet {
  connect = node.connect;
  disconnect = node.disconnect;
  port = node.port;
}

let callbacks: Map<number, FrameRequestCallback>;
let nextFrame: number;
let port: { onmessage: ((event: { data: unknown }) => void) | null; start: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
beforeEach(() => {
  vi.useFakeTimers();
  callbacks = new Map();
  nextFrame = 0;
  port = { onmessage: null, start: vi.fn(), close: vi.fn() };
  media.waitForPort.mockReset().mockResolvedValue(port);
  media.post.mockReset();
  media.discard.mockReset();
  node.connect.mockClear();
  node.disconnect.mockClear();
  vi.stubGlobal('VideoFrame', Frame);
  vi.stubGlobal('Worker', class { constructor() { throw new Error('Worker unavailable'); } });
  vi.stubGlobal('AudioWorkletNode', Worklet);
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callbacks.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { callbacks.delete(id); });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function tick(timestamp: number) {
  const current = [...callbacks.values()];
  callbacks.clear();
  await act(async () => { for (const callback of current) callback(timestamp); });
}

function setup() {
  const status = { current: {} as Record<string, { state: string; droppedFrames?: number }> };
  const zoom = { current: null };
  const track = { clone: () => track, stop: vi.fn() };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const context = {
    sampleRate: 48000, destination: {},
    audioWorklet: { addModule: vi.fn(async () => undefined) },
    createMediaStreamSource: vi.fn(() => source),
  };
  const api = { platform: 'darwin', startZoomStreaming: vi.fn(async () => 'session'), stopZoomStreaming: vi.fn(async () => undefined) };
  const tracking = {
    api, mountedRef: { current: true }, startingOutputs: { current: new Set() },
    cancelledStartingOutputs: { current: new Set() }, outputsEverLive: { current: new Set() },
    outputStatusRef: status, zoomStreaming: zoom, setOutputStatuses: vi.fn(), setReconnectCounts: vi.fn(),
    refreshStreamingStartedAt: vi.fn(), setActionError: vi.fn(), reportFailure: vi.fn(),
  };
  const canvas = { width: 2, height: 2 };
  const params = {
    project: { output: { streamAudioTrack: 1 } }, programCanvasRef: { current: canvas },
    ensureMixer: () => ({ context, resume: async () => undefined,
      destinationFor: () => ({ stream: { getAudioTracks: () => [track] } }) }),
    setStreamDialogOpen: vi.fn(),
  };
  const hook = renderHook(() => useZoomOutput(tracking as unknown as OutputTracking, params as unknown as ZoomOutputParams));
  return { ...hook, tracking, status, zoom, context, source, api, track };
}

describe('Zoom output video transport', () => {
  it('paces capture after ACK, reports skipped intervals, and keeps audio reachable and silent', async () => {
    const session = setup();
    await act(async () => { await session.result.current.startZoomStreaming('123456789', { width: 2, height: 2, frameRate: 30 } as never); });
    session.status.current.zoom = { state: 'live' };
    await act(async () => {
      session.result.current.actions.current.startActiveMedia();
      session.result.current.actions.current.startActiveMedia();
    });
    expect(session.context.audioWorklet.addModule).toHaveBeenCalledOnce();
    expect(session.source.connect).toHaveBeenCalledOnce();
    expect(node.connect).toHaveBeenCalledWith(session.context.destination);
    await tick(0);
    expect(media.post).toHaveBeenCalledTimes(1);
    expect(callbacks.size).toBe(0);
    await tick(16.67);
    expect(media.post).toHaveBeenCalledTimes(1);
    act(() => { port.onmessage?.({ data: { type: 'ack', media: 'video' } }); });
    await tick(16.67);
    expect(media.post).toHaveBeenCalledTimes(1);
    await tick(33.33);
    expect(media.post).toHaveBeenCalledTimes(2);
    act(() => { port.onmessage?.({ data: { type: 'ack', media: 'video' } }); });
    await tick(1100);
    expect(media.post).toHaveBeenCalledTimes(3);
    expect(session.status.current.zoom?.droppedFrames).toBeGreaterThan(25);
    act(() => { session.result.current.actions.current.disposeActive(true); });
    expect(session.api.stopZoomStreaming).toHaveBeenCalledWith('session');
    expect(port.close).toHaveBeenCalledOnce();
    expect(session.track.stop).toHaveBeenCalledOnce();
    expect(callbacks.size).toBe(0);
    session.unmount();
  });

  it('stops a session when the frame pipeline never acknowledges', async () => {
    const session = setup();
    await act(async () => { await session.result.current.startZoomStreaming('123456789', { width: 2, height: 2, frameRate: 30 } as never); });
    act(() => { session.result.current.actions.current.startActiveMedia(); });
    await act(async () => { await Promise.resolve(); });
    await tick(0);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(session.tracking.reportFailure).toHaveBeenCalledOnce();
    expect(session.api.stopZoomStreaming).toHaveBeenCalledWith('session');
    expect(port.close).toHaveBeenCalledOnce();
    session.unmount();
  });
});
