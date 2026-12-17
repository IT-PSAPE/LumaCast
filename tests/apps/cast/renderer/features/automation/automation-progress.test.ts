import { describe, expect, it, vi } from 'vitest';
import { createAutomationProgressStore } from '../../../../../../apps/cast/renderer/features/automation/automation-progress';

const started = (runId: string, automationId = 'a') => ({ type: 'started', runId, automationId, at: 100 }) as const;

describe('automation progress', () => {
  it('keeps the newest run of each automation', () => {
    const store = createAutomationProgressStore();
    store.push(started('r1'));
    store.push(started('r2', 'b'));
    store.push(started('r3'));
    expect(store.get('a')?.runId).toBe('r3');
    expect(store.get('b')?.runId).toBe('r2');
  });

  it('ignores what an older run of the same automation still reports', () => {
    const store = createAutomationProgressStore();
    store.push(started('r1'));
    store.push(started('r2'));
    const listener = vi.fn();
    store.subscribe(listener);
    store.push({ type: 'step', runId: 'r1', stepId: 's', status: 'done' });
    store.push({ type: 'ended', runId: 'r1', outcome: 'finished', at: 200 });
    expect(listener).not.toHaveBeenCalled();
    expect(store.get('a')).toMatchObject({ runId: 'r2', outcome: null, steps: {} });
  });

  it('shows an older active run after the newest run ends and keeps controls available', () => {
    const store = createAutomationProgressStore();
    store.push(started('r1'));
    store.push({ type: 'step', runId: 'r1', stepId: 'wait', status: 'running', endsAt: 300 });
    store.push(started('r2'));
    store.push({ type: 'ended', runId: 'r2', outcome: 'finished', at: 150 });
    expect(store.get('a')).toMatchObject({ runId: 'r1', outcome: null, steps: { wait: { status: 'running', endsAt: 300 } } });

    store.clear('a');
    expect(store.get('a')?.runId).toBe('r1');
    store.push({ type: 'step', runId: 'r1', stepId: 'wait', status: 'done' });
    expect(store.get('a')?.steps.wait).toEqual({ status: 'done' });
    store.push({ type: 'ended', runId: 'r1', outcome: 'cancelled', at: 200 });
    expect(store.get('a')).toMatchObject({ runId: 'r2', outcome: 'finished', endedAt: 150 });
    store.clear('a');
    expect(store.get('a')).toBeNull();
  });

  it('keeps other automations active when a run ends', () => {
    const store = createAutomationProgressStore();
    store.push(started('r1'));
    store.push(started('r2', 'b'));
    store.push({ type: 'ended', runId: 'r1', outcome: 'cancelled', at: 200 });
    store.clear('b');
    expect(store.get('a')).toMatchObject({ runId: 'r1', outcome: 'cancelled' });
    expect(store.get('b')).toMatchObject({ runId: 'r2', outcome: null });
    store.push({ type: 'ended', runId: 'unknown', outcome: 'finished', at: 200 });
    expect(store.get('b')).toMatchObject({ runId: 'r2', outcome: null });
  });

  it('clears a run that has ended, and never one that is running', () => {
    const store = createAutomationProgressStore();
    store.push(started('r1'));
    store.clear('a');
    expect(store.get('a')?.runId).toBe('r1');
    store.push({ type: 'ended', runId: 'r1', outcome: 'cancelled', at: 200 });
    store.clear('a');
    expect(store.get('a')).toBeNull();
  });

  it('tells listeners until they unsubscribe', () => {
    const store = createAutomationProgressStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.push(started('r1'));
    unsubscribe();
    store.push({ type: 'step', runId: 'r1', stepId: 's', status: 'running' });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
