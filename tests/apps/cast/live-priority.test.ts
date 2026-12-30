import { constants } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { putLiveFirst } from '../../../apps/cast/main/live-priority';

const system = vi.hoisted(() => ({ priorities: new Map<number, number>(), refused: new Set<number>(), running: [] as { pid: number }[], awake: new Set<number>() }));
vi.mock('electron', () => ({
  app: { getAppMetrics: () => system.running },
  powerSaveBlocker: { start: () => { system.awake.add(7); return 7; }, stop: (id: number) => { system.awake.delete(id); } },
}));
vi.mock('node:os', async (original) => ({
  ...await original<typeof import('node:os')>(),
  getPriority: (pid: number) => { if (!system.priorities.has(pid)) throw new Error('No such process'); return system.priorities.get(pid); },
  setPriority: (pid: number, priority: number) => { if (system.refused.has(pid)) throw new Error('EACCES'); system.priorities.set(pid, priority); },
}));

const { PRIORITY_ABOVE_NORMAL: ABOVE, PRIORITY_NORMAL: NORMAL } = constants.priority;
beforeEach(() => {
  vi.useFakeTimers();
  system.priorities = new Map([[1, NORMAL], [2, NORMAL], [3, NORMAL]]);
  system.refused = new Set();
  system.running = [{ pid: 1 }, { pid: 2 }];
});
afterEach(() => vi.useRealTimers());

it('puts the app first and keeps the computer awake only while something goes out', () => {
  let live = false;
  const end = putLiveFirst(() => live);
  vi.advanceTimersByTime(4_000);
  expect([...system.priorities.values()]).toEqual([NORMAL, NORMAL, NORMAL]);
  live = true;
  vi.advanceTimersByTime(2_000);
  expect(system.awake.size).toBe(1);
  // A process that starts later, or that Chromium set back.
  system.running.push({ pid: 3 });
  system.priorities.set(1, NORMAL);
  vi.advanceTimersByTime(2_000);
  expect([...system.priorities.values()]).toEqual([ABOVE, ABOVE, ABOVE]);
  live = false;
  vi.advanceTimersByTime(2_000);
  expect([...system.priorities.values()]).toEqual([NORMAL, NORMAL, NORMAL]);
  expect(system.awake.size).toBe(0);
  // Chromium keeps the one that draws higher by itself, and another lower.
  system.priorities.set(2, ABOVE).set(3, constants.priority.PRIORITY_BELOW_NORMAL);
  live = true;
  vi.advanceTimersByTime(2_000);
  expect([...system.priorities.values()]).toEqual([ABOVE, ABOVE, ABOVE]);
  end();
  expect([...system.priorities.values()]).toEqual([NORMAL, ABOVE, constants.priority.PRIORITY_BELOW_NORMAL]);
  expect(system.awake.size).toBe(0);
});

it('carries on when the system refuses or a process has just ended', () => {
  system.refused.add(1);
  system.running.push({ pid: 99 });
  const end = putLiveFirst(() => true);
  vi.advanceTimersByTime(2_000);
  expect(system.priorities.get(2)).toBe(ABOVE);
  expect(system.awake.size).toBe(1);
  end();
});
