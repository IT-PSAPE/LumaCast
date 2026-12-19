// @vitest-environment jsdom
import { type ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Timer } from '@lumacast/composition';
import { TimersProvider, useTimers } from '../../../apps/cast/renderer/contexts/timers/timers-context';

const fixture = vi.hoisted(() => ({
  timers: [] as Timer[],
  timersById: new Map<string, Timer>(),
  mutatePatch: vi.fn(async (operation: () => Promise<unknown>) => { await operation(); }),
  create: vi.fn(), update: vi.fn(), remove: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ mutatePatch: fixture.mutatePatch }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ timers: fixture.timers, timersById: fixture.timersById }),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: { createTimer: fixture.create, updateTimer: fixture.update, deleteTimer: fixture.remove },
}));

const timer: Timer = {
  id: 'count', name: 'Countdown', kind: 'countdown', durationSeconds: 3, targetTime: null,
  elapsedStartSeconds: 0, elapsedEndSeconds: null, allowOverrun: false, format: 'mm:ss',
  thresholds: [{ id: 'warn', atSeconds: 2, color: '#ffcc00' }], order: 0, createdAt: '', updatedAt: '',
};
const elapsed: Timer = { ...timer, id: 'elapsed', name: 'Elapsed', kind: 'elapsed', elapsedStartSeconds: 5, order: 1 };
const clock: Timer = { ...timer, id: 'clock', name: 'Clock', kind: 'countdown-to-time', targetTime: '10:00:10', order: 2 };

function setTimers(timers: Timer[]) {
  fixture.timers = timers;
  fixture.timersById = new Map(timers.map((value) => [value.id, value]));
}
function Wrapper({ children }: { children: ReactNode }) {
  return <TimersProvider>{children}</TimersProvider>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 18, 10, 0, 0));
  setTimers([timer, elapsed]);
  fixture.mutatePatch.mockClear();
  fixture.create.mockReset();
  fixture.update.mockReset();
  fixture.remove.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('timer runtime', () => {
  it('ticks only while needed and preserves unchanged readings across ticks', () => {
    const hook = renderHook(useTimers, { wrapper: Wrapper });
    const initial = hook.result.current.readings;
    expect(initial.count).toMatchObject({ text: '00:03', phase: 'idle' });
    expect(initial.elapsed).toMatchObject({ text: '00:05', phase: 'idle' });
    expect(vi.getTimerCount()).toBe(0);
    act(() => hook.result.current.start('count'));
    expect(vi.getTimerCount()).toBe(1);
    expect(hook.result.current.readings.count.phase).toBe('running');
    expect(hook.result.current.readings.elapsed).toBe(initial.elapsed);
    const beforeTick = hook.result.current.readings;
    act(() => vi.advanceTimersByTime(250));
    expect(hook.result.current.readings).toBe(beforeTick);
    act(() => vi.advanceTimersByTime(750));
    expect(hook.result.current.readings.count).toMatchObject({ text: '00:02', color: '#ffcc00' });
    act(() => hook.result.current.pause('count'));
    expect(hook.result.current.readings.count.phase).toBe('paused');
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(5000));
    expect(hook.result.current.readings.count.text).toBe('00:02');
    act(() => hook.result.current.toggle('count'));
    act(() => vi.advanceTimersByTime(2000));
    expect(hook.result.current.readings.count).toMatchObject({ text: '00:00', phase: 'finished' });
    act(() => hook.result.current.toggle('count'));
    expect(vi.getTimerCount()).toBe(0);
    act(() => hook.result.current.reset('count'));
    expect(hook.result.current.readings.count).toMatchObject({ text: '00:03', phase: 'idle' });
    hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('coordinates all controls, applies edits immediately, and removes stale run states', () => {
    const hook = renderHook(useTimers, { wrapper: Wrapper });
    act(() => hook.result.current.startAll());
    expect(hook.result.current.runStates).toMatchObject({
      count: { status: 'running' }, elapsed: { status: 'running' },
    });
    act(() => vi.advanceTimersByTime(1500));
    expect(hook.result.current.readings.elapsed.text).toBe('00:06');
    act(() => hook.result.current.pauseAll());
    expect(hook.result.current.runStates.elapsed.status).toBe('paused');
    expect(vi.getTimerCount()).toBe(0);
    setTimers([{ ...timer, durationSeconds: 10, allowOverrun: true }]);
    hook.rerender();
    expect(hook.result.current.runStates.elapsed).toBeUndefined();
    expect(hook.result.current.readings.elapsed).toBeUndefined();
    expect(hook.result.current.readings.count.text).toBe('00:09');
    act(() => hook.result.current.resetAll());
    expect(hook.result.current.runStates.count.status).toBe('idle');
    expect(hook.result.current.readings.count.text).toBe('00:10');
    act(() => hook.result.current.toggle('count'));
    expect(hook.result.current.runStates.count.status).toBe('running');
    hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('handles pause and toggle controls before any timer has been started', () => {
    const hook = renderHook(useTimers, { wrapper: Wrapper });
    act(() => hook.result.current.pause('count'));
    expect(hook.result.current.runStates.count.status).toBe('paused');
    act(() => hook.result.current.toggle('elapsed'));
    expect(hook.result.current.runStates.elapsed.status).toBe('running');
    act(() => hook.result.current.toggle('elapsed'));
    expect(hook.result.current.runStates.elapsed.status).toBe('paused');
    act(() => hook.result.current.resetAll());
    expect(hook.result.current.runStates.count.status).toBe('idle');
    setTimers([timer, elapsed, clock]);
    hook.rerender();
    act(() => hook.result.current.pauseAll());
    expect(hook.result.current.runStates.clock.status).toBe('paused');
  });

  it('updates wall-clock countdowns without starting them and respects changed targets', () => {
    setTimers([clock]);
    const hook = renderHook(useTimers, { wrapper: Wrapper });
    expect(hook.result.current.readings.clock).toMatchObject({ text: '00:10', phase: 'running' });
    expect(vi.getTimerCount()).toBe(1);
    act(() => vi.advanceTimersByTime(2000));
    expect(hook.result.current.readings.clock.text).toBe('00:08');
    setTimers([{ ...clock, targetTime: '10:00:01', allowOverrun: true }]);
    hook.rerender();
    expect(hook.result.current.readings.clock).toMatchObject({ text: '-00:01', phase: 'overrun' });
    setTimers([{ ...clock, targetTime: null }]);
    hook.rerender();
    expect(hook.result.current.readings.clock.phase).toBe('idle');
    setTimers([]);
    hook.rerender();
    expect(hook.result.current.readings).toEqual({});
    expect(vi.getTimerCount()).toBe(0);
  });

  it('persists creation, duplication, updates and deletion through snapshot patches', async () => {
    const created = { ...timer, id: 'new', name: 'New' };
    fixture.create.mockResolvedValue({ upserts: { timers: [created] } });
    fixture.update.mockResolvedValue({ upserts: {} });
    fixture.remove.mockResolvedValue({ upserts: {} });
    const hook = renderHook(useTimers, { wrapper: Wrapper });
    await act(async () => {
      expect(await hook.result.current.createTimer({ name: 'New', kind: 'elapsed' })).toBe(created);
    });
    expect(fixture.create).toHaveBeenCalledWith({ name: 'New', kind: 'elapsed', durationSeconds: undefined, format: undefined });
    await act(async () => {
      expect(await hook.result.current.duplicateTimer('missing')).toBeNull();
      expect(await hook.result.current.duplicateTimer('count')).toBe(created);
    });
    expect(fixture.create).toHaveBeenLastCalledWith({
      name: 'Countdown copy', kind: 'countdown', durationSeconds: 3, targetTime: null,
      elapsedStartSeconds: 0, elapsedEndSeconds: null, allowOverrun: false, format: 'mm:ss', thresholds: timer.thresholds,
    });
    await act(async () => {
      await hook.result.current.updateTimer('count', { name: 'Renamed' });
      await hook.result.current.deleteTimer('count');
    });
    expect(fixture.update).toHaveBeenCalledWith({ id: 'count', name: 'Renamed' });
    expect(fixture.remove).toHaveBeenCalledWith('count');
    expect(fixture.mutatePatch).toHaveBeenCalledTimes(4);
    fixture.create.mockResolvedValue({ upserts: {} });
    await act(async () => { expect(await hook.result.current.createTimer()).toBeNull(); });
  });

  it('requires its provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(useTimers)).toThrow('useTimers must be used within TimersProvider');
    vi.restoreAllMocks();
  });
});
