import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({ useNdi: vi.fn(), useNdiOutputStatus: vi.fn() }));
const { DEFAULT_OUTPUT_CHANNELS, useOutputChannelsStore } = await import('../../../../../../apps/cast/renderer/contexts/output-channels');
const { useDisplayOutput } = await import('../../../../../../apps/cast/renderer/contexts/output-channels/use-display-output');
const { parseOutputWindowName } = await import('../../../../../../apps/cast/main/bridge-channels');

const projector = { id: '5', name: 'Projector', width: 1920, height: 1080, hostsWorkbench: false };
const channel = { ...DEFAULT_OUTPUT_CHANNELS[0]!, destination: { kind: 'display', displayId: '5', displayName: 'Projector' } as const };
const stream = {} as MediaStream;
const store = () => useOutputChannelsStore.getState();

function fakePopup() {
  const popup = { document: document.implementation.createHTMLDocument(''), closed: false, close: vi.fn(() => { popup.closed = true; }) };
  return popup;
}
let popup: ReturnType<typeof fakePopup>;
const open = vi.fn<(...args: unknown[]) => unknown>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  popup = fakePopup();
  open.mockReset().mockImplementation(() => popup);
  vi.stubGlobal('open', open);
  useOutputChannelsStore.setState({ channels: [channel], activeIds: new Set(['audience']), displays: [projector], reports: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('useDisplayOutput', () => {
  it('opens one window that names its display to main, silent, and closes it when the output stops', () => {
    const view = renderHook(() => useDisplayOutput(channel, stream));
    const [url, name] = open.mock.calls[0] as [string, string];
    expect(url).toBe('about:blank');
    expect(parseOutputWindowName(name)).toBe('5');
    expect(popup.document.querySelector('video')).toMatchObject({ srcObject: stream, muted: true });
    expect(store().reports).toEqual({ audience: { kind: 'live' } });

    view.unmount();
    expect(popup.close).toHaveBeenCalledOnce();
    expect(store().reports).toEqual({});
  });

  it('turns the output off when the operator presses Escape on it', () => {
    renderHook(() => useDisplayOutput(channel, stream));
    act(() => { popup.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(popup.closed).toBe(true);
    act(() => { vi.advanceTimersByTime(1500); });
    expect(store().activeIds.size).toBe(0);
  });

  it('waits for a display that is unplugged and opens again when it is back', () => {
    renderHook(() => useDisplayOutput(channel, stream));
    act(() => { popup.closed = true; vi.advanceTimersByTime(600); store().setDisplays([]); });
    act(() => { vi.advanceTimersByTime(2000); });
    expect([...store().activeIds]).toEqual(['audience']);
    expect(store().reports.audience).toEqual({ kind: 'unavailable', message: 'The display is not connected.' });

    popup = fakePopup();
    act(() => store().setDisplays([projector]));
    expect(open).toHaveBeenCalledTimes(2);
    expect(store().reports.audience).toEqual({ kind: 'live' });
  });

  it('stays disconnected when another display has the same name', () => {
    renderHook(() => useDisplayOutput(channel, stream));
    act(() => store().setDisplays([{ ...projector, id: '9' }]));
    expect(popup.close).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
    expect(store().reports.audience).toEqual({ kind: 'unavailable', message: 'The display is not connected.' });
    expect(store().activeIds.has('audience')).toBe(true);

    popup = fakePopup();
    act(() => store().setDisplays([projector]));
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('says when no display is chosen or the window is refused', () => {
    renderHook(() => useDisplayOutput({ ...channel, destination: { kind: 'display', displayId: null, displayName: null } }, stream));
    expect(open).not.toHaveBeenCalled();
    expect(store().reports.audience).toEqual({ kind: 'unavailable', message: 'No display is chosen.' });
    cleanup();
    open.mockReturnValue(null);
    renderHook(() => useDisplayOutput(channel, stream));
    expect(store().reports.audience).toEqual({ kind: 'unavailable', message: 'The output window could not be opened.' });
  });

  it('handles a window destroyed while its display is being removed', () => {
    popup.closed = true;
    renderHook(() => useDisplayOutput(channel, stream));
    expect(store().reports.audience).toEqual({ kind: 'unavailable', message: 'The output window could not be opened.' });
    expect(popup.document.querySelector('video')).toBeNull();
  });
});
