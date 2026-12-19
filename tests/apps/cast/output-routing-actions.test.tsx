// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OUTPUT_CHANNELS, MAX_OUTPUT_CHANNELS, type OutputChannel } from '../../../apps/cast/renderer/contexts/output-channels/output-channels';
import { useOutputChannelsStore } from '../../../apps/cast/renderer/contexts/output-channels/output-channels-store';
import { setOutputChannelEnabled, useOutputChannelActions, useOutputChannels } from '../../../apps/cast/renderer/contexts/output-channels/use-output-channels';

const bridge = vi.hoisted(() => ({
  state: { audience: false, stage: false, 'aux-1': false, 'aux-2': false } as Record<string, boolean>,
  switch: vi.fn<(name: string, enabled: boolean) => Promise<void>>(),
  status: { audience: { kind: 'off' }, stage: { kind: 'off' }, 'aux-1': { kind: 'off' }, 'aux-2': { kind: 'off' } },
}));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({
  useAppStore: { getState: () => ({ ndiOutputState: bridge.state, setNdiOutputEnabled: bridge.switch }) },
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useNdiOutputStatus: () => bridge.status }));

const display = { id: 'projector', name: 'Projector', width: 1920, height: 1080, hostsWorkbench: false };
const screen: OutputChannel = { id: 'screen', name: 'Screen', input: 'show-program', hiddenLayers: [], destination: { kind: 'display', displayId: display.id, displayName: display.name }, autoStart: false };
const state = () => useOutputChannelsStore.getState();
const find = (id: string) => state().channels.find((channel) => channel.id === id);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  bridge.state = { audience: false, stage: false, 'aux-1': false, 'aux-2': false };
  bridge.switch.mockReset().mockImplementation(async (name, enabled) => { bridge.state[name] = enabled; });
  useOutputChannelsStore.setState({ channels: [...DEFAULT_OUTPUT_CHANNELS, screen], activeIds: new Set(), reports: {}, displays: [display], streamFeeds: {}, launching: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('output control and routing', () => {
  it('moves a live native sender to a display only after the stop is acknowledged', async () => {
    let finish!: () => void;
    bridge.state.audience = true;
    bridge.switch.mockImplementationOnce(async (name, enabled) => {
      await new Promise<void>((resolve) => { finish = resolve; });
      bridge.state[name] = enabled;
    });
    const { result } = renderHook(() => useOutputChannelActions());
    act(() => result.current.setDisplay('audience', display.id));
    expect(find('audience')?.destination.kind).toBe('ndi');
    expect(state().activeIds.has('audience')).toBe(false);
    await act(async () => { finish(); });
    expect(bridge.switch).toHaveBeenCalledWith('audience', false);
    expect(find('audience')?.destination).toEqual({ kind: 'display', displayId: display.id, displayName: display.name });
    expect(state().activeIds.has('audience')).toBe(true);
    expect(JSON.parse(localStorage.getItem('lumacast.output-channels')!)[0].destination.kind).toBe('display');
  });

  it('keeps the old route on stop failure and processes subsequent actions', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    bridge.state.audience = true;
    bridge.switch.mockRejectedValueOnce(new Error('sender unavailable'));
    const { result } = renderHook(() => useOutputChannelActions());
    await act(async () => {
      result.current.setDisplay('audience', display.id);
      result.current.toggle('screen');
    });
    expect(find('audience')?.destination.kind).toBe('ndi');
    expect(state().activeIds.has('screen')).toBe(true);
    expect(log).toHaveBeenCalledWith('[outputs] Channel action failed:', expect.any(Error));
  });

  it('switches a window feed to a native sender and serializes toggles across controls', async () => {
    const first = renderHook(() => useOutputChannelActions());
    const second = renderHook(() => useOutputChannelActions());
    act(() => first.result.current.toggle('screen'));
    expect(state().activeIds.has('screen')).toBe(true);
    await act(async () => {
      first.result.current.setDestination('screen', 'ndi');
      second.result.current.toggle('screen');
    });
    expect(find('screen')?.destination).toEqual({ kind: 'ndi', sender: 'aux-1' });
    expect(bridge.switch.mock.calls).toEqual([['aux-1', true], ['aux-1', false]]);
    expect(state().activeIds.has('screen')).toBe(false);
  });

  it('keeps Stream preview away from NDI and feedback routes when inputs change', () => {
    const { result } = renderHook(() => useOutputChannelActions());
    act(() => result.current.setDestination('screen', 'stream'));
    act(() => result.current.setInput('screen', 'stream-preview'));
    expect(find('screen')?.destination).toEqual({ kind: 'display', displayId: null, displayName: null });
    act(() => {
      result.current.setDestination('screen', 'stream');
      result.current.setDestination('screen', 'ndi');
    });
    expect(find('screen')?.destination.kind).toBe('display');
    act(() => result.current.setInput('screen', 'show-program'));
    act(() => result.current.setDestination('screen', 'stream'));
    expect(find('screen')?.destination.kind).toBe('stream');
  });

  it('protects Audience, removes running channels safely, and enforces capacity', async () => {
    const { result } = renderHook(() => useOutputChannelActions());
    act(() => { result.current.remove('audience'); result.current.toggle('screen'); result.current.remove('screen'); });
    expect(find('audience')).toBeDefined();
    expect(find('screen')).toBeUndefined();
    expect(state().activeIds.has('screen')).toBe(false);
    let id: string | null = null;
    act(() => { id = result.current.add(); });
    expect(find(id!)?.autoStart).toBe(true);
    act(() => result.current.update(id!, { name: '  Main screen  ', hiddenLayers: ['video'] }));
    expect(find(id!)?.name).toBe('Main screen');
    const many = Array.from({ length: MAX_OUTPUT_CHANNELS }, (_, index) => ({ ...screen, id: 'screen-' + index }));
    act(() => state().saveChannels(many));
    expect(result.current.add()).toBeNull();
  });

  it('reports window state and native status using the same channel entries', async () => {
    const { result, rerender } = renderHook(() => useOutputChannels());
    expect(result.current.find(({ channel }) => channel.id === 'screen')?.status.kind).toBe('off');
    await act(async () => { await setOutputChannelEnabled('screen', true); });
    expect(result.current.find(({ channel }) => channel.id === 'screen')?.status.kind).toBe('ready');
    act(() => state().report('screen', { kind: 'unavailable', message: 'Display disconnected' }));
    expect(result.current.find(({ channel }) => channel.id === 'screen')?.status).toEqual({ kind: 'unavailable', reason: 'error', message: 'Display disconnected' });
    bridge.status = { ...bridge.status, audience: { kind: 'live' } };
    rerender();
    expect(result.current[0]?.status.kind).toBe('live');
    await act(async () => { await setOutputChannelEnabled('screen', false); });
    expect(state().reports.screen).toBeUndefined();
  });
});
