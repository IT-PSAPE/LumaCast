// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOutputWindow } from '../../../apps/cast/renderer/contexts/output-channels/output-window';
import { useDisplayOutput } from '../../../apps/cast/renderer/contexts/output-channels/use-display-output';
import { useOutputChannelsStore } from '../../../apps/cast/renderer/contexts/output-channels/output-channels-store';
import type { OutputChannel } from '../../../apps/cast/renderer/contexts/output-channels/output-channels';

const display = { id: 'screen-2', name: 'Screen', width: 1920, height: 1080, hostsWorkbench: true };
const channel: OutputChannel = { id: 'test-screen', name: 'Screen', input: 'show-program', hiddenLayers: [], destination: { kind: 'display', displayId: display.id, displayName: display.name }, autoStart: false };
const canvas = document.createElement('canvas');
const canvasRef = { current: canvas };
let drops = 0;
const drawImage = vi.fn();
const unsubscribe = vi.fn();
const subscribe = vi.fn((_source: HTMLCanvasElement, _draw: (track?: MediaStreamTrack, missed?: number) => void) => unsubscribe);
const store = () => useOutputChannelsStore.getState();

function popup() {
  const page = document.implementation.createHTMLDocument('output');
  const result = { document: page, closed: false, close: vi.fn(() => { result.closed = true; }) };
  return result;
}
let open: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  drops = 0;
  Object.defineProperty(HTMLVideoElement.prototype, 'getVideoPlaybackQuality', { configurable: true, value: () => ({ droppedVideoFrames: drops }) });
  vi.useFakeTimers();
  canvas.width = 1920;
  canvas.height = 1080;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal('MediaStream', class { constructor(readonly tracks: MediaStreamTrack[]) {} });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  open = vi.spyOn(window, 'open').mockReturnValue(null);
  useOutputChannelsStore.setState({ channels: [channel], activeIds: new Set([channel.id]), reports: {}, displays: [] });
});
afterEach(() => { Reflect.deleteProperty(HTMLVideoElement.prototype, 'getVideoPlaybackQuality'); cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('display windows', () => {
  it('paints a still immediately, follows size changes, closes on Escape and detaches once', () => {
    const target = popup();
    open.mockReturnValue(target as unknown as Window);
    const onClosed = vi.fn();
    const handle = openOutputWindow({ displayId: display.id, channelId: channel.id, canvas, subscribe, onClosed });
    expect(open).toHaveBeenCalledWith('about:blank', 'lumacast-output:screen-2:test-screen', 'popup');
    const mirror = target.document.querySelector('canvas')!;
    expect([mirror.width, mirror.height]).toEqual([1920, 1080]);
    expect(drawImage).toHaveBeenCalledWith(canvas, 0, 0);
    canvas.width = 1280;
    canvas.height = 720;
    subscribe.mock.calls[0][1]();
    expect([mirror.width, mirror.height]).toEqual([1280, 720]);
    expect(drawImage).toHaveBeenCalledTimes(2);
    target.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(target.close).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(500);
    expect(onClosed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(onClosed).toHaveBeenCalledOnce();
    handle?.close();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('shows only the selected live video, keeps composing while it starts, and cuts back synchronously', async () => {
    const target = popup();
    open.mockReturnValue(target as unknown as Window);
    const stop = vi.fn();
    const track = { stop } as unknown as MediaStreamTrack;
    const onMissedFrames = vi.fn();
    const handle = openOutputWindow({ displayId: display.id, channelId: channel.id, canvas, subscribe, onClosed: vi.fn(), onMissedFrames });
    const draw = subscribe.mock.calls[0][1];
    draw(track);
    const video = target.document.querySelector('video')!;
    expect(video.srcObject).toMatchObject({ tracks: [track] });
    expect(video.autoplay && video.muted && video.playsInline).toBe(true);
    expect(video.style.opacity).toBe('0');
    await Promise.resolve();
    expect(video.style.opacity).toBe('1');
    drawImage.mockClear();
    drops = 3;
    draw(track, 10); // The direct player owns cadence, independent of missed composition slots.
    vi.advanceTimersByTime(500);
    expect(onMissedFrames).toHaveBeenCalledWith(3);
    expect(drawImage).not.toHaveBeenCalled();
    draw(undefined, 2);
    vi.advanceTimersByTime(500);
    expect(onMissedFrames).toHaveBeenLastCalledWith(5);
    expect(video.srcObject).toBeNull();
    expect(target.document.querySelector('video')).toBeNull();
    expect(drawImage).toHaveBeenCalledOnce();
    draw(track);
    handle?.close();
    await Promise.resolve();
    expect(target.document.querySelector('video')).toBeNull();
    expect(stop).not.toHaveBeenCalled();
  });

  it('continues on the composed frame if direct playback fails, without a retry loop', async () => {
    const target = popup();
    open.mockReturnValue(target as unknown as Window);
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error('Cannot play'));
    const handle = openOutputWindow({ displayId: display.id, channelId: channel.id, canvas, subscribe, onClosed: vi.fn() });
    const track = {} as MediaStreamTrack;
    const draw = subscribe.mock.calls[0][1];
    draw(track);
    await Promise.resolve();
    await Promise.resolve();
    draw(track);
    expect(target.document.querySelector('video')).toBeNull();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce();
    expect(drawImage).toHaveBeenCalledTimes(3);
    handle?.close();
  });

  it('closes programmatically without reporting an operator action and handles blocked popups', () => {
    const onClosed = vi.fn();
    const options = { displayId: display.id, channelId: channel.id, canvas, subscribe, onClosed };
    expect(openOutputWindow(options)).toBeNull();
    const window = popup();
    open.mockReturnValue(window as unknown as Window);
    const handle = openOutputWindow(options);
    handle?.close();
    vi.advanceTimersByTime(1500);
    expect(window.close).toHaveBeenCalledOnce();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('waits for a disconnected display, retries after reconnect, and stops on operator close', () => {
    const first = popup();
    const second = popup();
    open.mockReturnValueOnce(first as unknown as Window).mockReturnValueOnce(second as unknown as Window);
    const { unmount } = renderHook(() => useDisplayOutput(channel, canvasRef, subscribe));
    expect(store().reports[channel.id]).toEqual({ kind: 'unavailable', message: 'The display is not connected.' });
    act(() => store().setDisplays([display]));
    expect(store().reports[channel.id]).toEqual({ kind: 'live' });
    act(() => store().setDisplays([]));
    expect(first.close).toHaveBeenCalledOnce();
    expect(store().activeIds.has(channel.id)).toBe(true);
    act(() => store().setDisplays([display]));
    second.close();
    act(() => vi.advanceTimersByTime(1000));
    expect(store().activeIds.has(channel.id)).toBe(false);
    unmount();
    expect(store().reports[channel.id]).toBeUndefined();
  });

  it('announces missing selection and blocked windows and clears stale reports on unmount', () => {
    const unselected: OutputChannel = { ...channel, destination: { kind: 'display', displayId: null, displayName: null } };
    const { rerender, unmount } = renderHook(({ selected }: { selected: OutputChannel }) => useDisplayOutput(selected, canvasRef, subscribe), { initialProps: { selected: unselected } });
    expect(store().reports[channel.id]).toEqual({ kind: 'unavailable', message: 'No display is chosen.' });
    act(() => store().setDisplays([display]));
    rerender({ selected: channel });
    expect(store().reports[channel.id]).toEqual({ kind: 'unavailable', message: 'The output window could not be opened.' });
    act(() => store().setDisplays([]));
    unmount();
    expect(store().reports[channel.id]).toBeUndefined();
  });
});
