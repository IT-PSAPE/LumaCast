import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  outputState: { audience: false, stage: false, 'aux-1': false, 'aux-2': false } as Record<string, boolean>,
  setOutputEnabled: vi.fn(),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useNdi: () => ({ state: { outputState: mocks.outputState }, actions: { setOutputEnabled: mocks.setOutputEnabled } }),
  useNdiOutputStatus: () => Object.fromEntries(Object.entries(mocks.outputState).map(([name, on]) => [name, { kind: on ? 'ready' : 'off' }])),
}));
const { DEFAULT_OUTPUT_CHANNELS, setWindowOutputEnabled, useOutputChannelActions, useOutputChannels, useOutputChannelsStore } = await import(
  '../../../../../../apps/cast/renderer/contexts/output-channels'
);
const store = () => useOutputChannelsStore.getState();
const channel = (id: string) => store().channels.find((candidate) => candidate.id === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.outputState = { audience: false, stage: false, 'aux-1': false, 'aux-2': false };
  useOutputChannelsStore.setState({
    channels: DEFAULT_OUTPUT_CHANNELS, activeIds: new Set(), reports: {}, streamFeeds: {},
    displays: [{ id: '5', name: 'Projector', width: 1920, height: 1080, hostsWorkbench: false }],
  });
});
afterEach(cleanup);

const actions = () => renderHook(() => useOutputChannelActions()).result;

describe('useOutputChannelActions', () => {
  it('turns an NDI output on through main and a display output on in this window', () => {
    const { current } = actions();
    current.toggle('audience');
    expect(mocks.setOutputEnabled).toHaveBeenCalledExactlyOnceWith('audience', true);

    act(() => current.setDestination('stage', 'display'));
    act(() => current.toggle('stage'));
    expect([...store().activeIds]).toEqual(['stage']);
    expect(mocks.setOutputEnabled).toHaveBeenCalledOnce();
  });

  it('keeps an output on when its route changes, and stops the old route first', () => {
    mocks.outputState = { ...mocks.outputState, audience: true };
    const { current } = actions();
    act(() => current.setDestination('audience', 'display'));
    expect(mocks.setOutputEnabled.mock.calls).toEqual([['audience', false]]);
    expect([...store().activeIds]).toEqual(['audience']);

    act(() => current.setDestination('audience', 'ndi'));
    expect([...store().activeIds]).toEqual([]);
    expect(mocks.setOutputEnabled.mock.calls).toEqual([['audience', false], ['audience', true]]);
  });

  it('does not start an output that was off when its route changes', () => {
    const { current } = actions();
    act(() => current.setDestination('audience', 'display'));
    expect(store().activeIds.size).toBe(0);
    expect(mocks.setOutputEnabled).not.toHaveBeenCalled();
  });

  it('moves an output to a display when the new input cannot reach its destination', () => {
    const { current } = actions();
    act(() => current.setInput('audience', 'stream-preview'));
    expect(channel('audience')).toMatchObject({ input: 'stream-preview', destination: { kind: 'display', displayId: null } });
  });

  it('adds, names, saves and removes outputs, but never removes Audience', () => {
    const { current } = actions();
    let added: string | null = null;
    act(() => { added = current.add(); });
    const { id, name } = store().channels[2]!;
    expect(added).toBe(id);
    expect(name).toBe('Output 3');
    act(() => current.setDisplay(id, '5'));
    expect(JSON.parse(window.localStorage.getItem('lumacast.output-channels')!)[2].destination).toEqual({ kind: 'display', displayId: '5', displayName: 'Projector' });

    act(() => current.setEnabled(id, true));
    act(() => current.remove(id));
    act(() => current.remove('stage'));
    act(() => current.remove('audience'));
    expect(store().channels.map((entry) => entry.id)).toEqual(['audience']);
    expect(mocks.setOutputEnabled).toHaveBeenCalledWith('stage', false);
    expect(store().activeIds.size).toBe(0);
  });

  it('gives added outputs at most two NDI senders', () => {
    const { current } = actions();
    for (let index = 0; index < 3; index += 1) act(() => current.add());
    for (const entry of store().channels.slice(2)) act(() => current.setDestination(entry.id, 'ndi'));
    expect(store().channels.slice(2).map(({ destination }) => (destination.kind === 'ndi' ? destination.sender : destination.kind))).toEqual(['aux-1', 'aux-2', 'display']);
  });
});

describe('useOutputChannels', () => {
  it('reads NDI outputs from main and the rest from what their window reported', () => {
    mocks.outputState = { ...mocks.outputState, stage: true };
    const { result } = renderHook(() => useOutputChannels());
    const statuses = () => result.current.map(({ status }) => status.kind);
    expect(statuses()).toEqual(['off', 'ready']);

    act(() => useOutputChannelsStore.setState({ channels: [{ ...channel('audience'), destination: { kind: 'stream' } }, channel('stage')] }));
    act(() => store().setActive('audience', true));
    expect(statuses()).toEqual(['ready', 'ready']);
    act(() => store().report('audience', { kind: 'live' }));
    expect(statuses()).toEqual(['live', 'ready']);
    act(() => store().report('audience', { kind: 'unavailable', message: 'No display is chosen.' }));
    expect(result.current[0]!.status).toEqual({ kind: 'unavailable', reason: 'error', message: 'No display is chosen.' });
    act(() => store().setActive('audience', false));
    expect(statuses()).toEqual(['off', 'ready']);
  });
});

describe('setWindowOutputEnabled', () => {
  it('leaves NDI outputs and unknown names to main', () => {
    expect(setWindowOutputEnabled('audience', true)).toBe(false);
    expect(setWindowOutputEnabled('nothing', true)).toBe(false);
    act(() => useOutputChannelsStore.setState({ channels: [{ ...channel('audience'), destination: { kind: 'stream' } }] }));
    expect(setWindowOutputEnabled('audience', true)).toBe(true);
    expect([...store().activeIds]).toEqual(['audience']);
  });
});
