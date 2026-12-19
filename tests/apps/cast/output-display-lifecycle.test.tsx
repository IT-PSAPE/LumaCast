// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOutputWindow } from '../../../apps/cast/renderer/contexts/output-channels/output-window';
import { useDisplayOutput } from '../../../apps/cast/renderer/contexts/output-channels/use-display-output';
import { useOutputChannelsStore } from '../../../apps/cast/renderer/contexts/output-channels/output-channels-store';
import type { OutputChannel } from '../../../apps/cast/renderer/contexts/output-channels/output-channels';

const display = { id: 'screen-2', name: 'Screen', width: 1920, height: 1080, hostsWorkbench: true };
const channel: OutputChannel = { id: 'test-screen', name: 'Screen', input: 'show-program', hiddenLayers: [], destination: { kind: 'display', displayId: display.id, displayName: display.name }, autoStart: false };
const stream = {} as MediaStream;
const store = () => useOutputChannelsStore.getState();

function popup() {
  const page = document.implementation.createHTMLDocument('output');
  const result = { document: page, closed: false, close: vi.fn(() => { result.closed = true; }) };
  return result;
}
let open: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  open = vi.spyOn(window, 'open').mockReturnValue(null);
  useOutputChannelsStore.setState({ channels: [channel], activeIds: new Set([channel.id]), reports: {}, displays: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('display windows', () => {
  it('plays a muted inline picture, handles Escape, and reports a user-closed window once', () => {
    const window = popup();
    open.mockReturnValue(window as unknown as Window);
    const onClosed = vi.fn();
    const handle = openOutputWindow({ displayId: display.id, channelId: channel.id, stream, onClosed });
    expect(open).toHaveBeenCalledWith('about:blank', 'lumacast-output:screen-2:test-screen', 'popup');
    const video = window.document.querySelector('video')!;
    expect(video.srcObject).toBe(stream);
    expect(video.autoplay && video.muted && video.playsInline).toBe(true);
    window.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(window.close).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(500);
    expect(onClosed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(onClosed).toHaveBeenCalledOnce();
    handle?.close();
    expect(video.srcObject).toBeNull();
  });

  it('closes programmatically without reporting an operator action and handles blocked popups', () => {
    const onClosed = vi.fn();
    const options = { displayId: display.id, channelId: channel.id, stream, onClosed };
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
    const { rerender, unmount } = renderHook(({ picture }: { picture: MediaStream | null }) => useDisplayOutput(channel, picture), { initialProps: { picture: stream as MediaStream | null } });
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
    rerender({ picture: null });
    unmount();
    expect(store().reports[channel.id]).toBeUndefined();
  });

  it('announces missing selection and blocked windows and clears stale reports on unmount', () => {
    const unselected: OutputChannel = { ...channel, destination: { kind: 'display', displayId: null, displayName: null } };
    const { rerender, unmount } = renderHook(({ selected }: { selected: OutputChannel }) => useDisplayOutput(selected, stream), { initialProps: { selected: unselected } });
    expect(store().reports[channel.id]).toEqual({ kind: 'unavailable', message: 'No display is chosen.' });
    act(() => store().setDisplays([display]));
    rerender({ selected: channel });
    expect(store().reports[channel.id]).toEqual({ kind: 'unavailable', message: 'The output window could not be opened.' });
    act(() => store().setDisplays([]));
    unmount();
    expect(store().reports[channel.id]).toBeUndefined();
  });
});
