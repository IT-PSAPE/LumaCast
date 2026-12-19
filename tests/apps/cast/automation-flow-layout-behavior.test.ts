import { describe, expect, it, vi } from 'vitest';
import { OTHERWISE, type AutomationStep, type AutomationRunView } from '@lumacast/automation';
import {
  FLOW_CARD_HEIGHT, FLOW_CARD_WIDTH, FLOW_TRIGGER_WIDTH, TRIGGER_KEY, flowMarks, isLineTravelled,
  joinKey, layoutFlow, linePath, pathKey, stepKey,
} from '../../../apps/cast/renderer/features/automation/flow-layout';
import { createAutomationProgressStore } from '../../../apps/cast/renderer/features/automation/automation-progress';

const cue = (id: string): AutomationStep => ({ kind: 'cue', id, cueId: 'cue' });
const wait = (id: string): AutomationStep => ({ kind: 'wait', id, durationMs: 100 });
const decision = (id: string, otherwise: AutomationStep[] = []): AutomationStep => ({
  kind: 'decision', id,
  paths: [{ id: 'early', when: { kind: 'before', time: '12:00' }, steps: [cue('morning')] }],
  otherwise,
});
const parallel = (id: string): AutomationStep => ({
  kind: 'parallel', id,
  branches: [{ id: 'empty', steps: [] }, { id: 'busy', steps: [wait('delay'), cue('light')] }],
});

describe('automation flow layout', () => {
  it('leaves an insertion point after the trigger when the flow is empty', () => {
    const layout = layoutFlow([]);
    expect(layout.width).toBe(FLOW_TRIGGER_WIDTH);
    expect(layout.nodes).toEqual([{ key: TRIGGER_KEY, kind: 'trigger', x: layout.width / 2, y: 0 }]);
    expect(layout.slots).toMatchObject([{ list: { kind: 'root' }, index: 0, open: true }]);
    expect(layout.lines[0].to).toBeNull();
    expect(layout.height).toBeGreaterThan(FLOW_CARD_HEIGHT);
  });

  it('lays out parallel lanes and decision paths, rejoins them, and offers slots in each list', () => {
    const layout = layoutFlow([cue('first'), parallel('parallel'), decision('choice', [wait('late')]), cue('last')]);
    const node = (key: string) => layout.nodes.find((entry) => entry.key === key)!;
    expect(layout.width).toBeGreaterThanOrEqual(2 * FLOW_CARD_WIDTH);
    expect(node(stepKey('first')).y).toBeLessThan(node(stepKey('parallel')).y);
    expect(node(stepKey('delay')).x).toBeGreaterThan(node(stepKey('parallel')).x);
    expect(node(joinKey('parallel')).y).toBeGreaterThan(node(stepKey('light')).y);
    expect(node(pathKey('choice', 'early')).x).toBeLessThan(node(pathKey('choice', OTHERWISE)).x);
    expect(node(stepKey('last')).y).toBeGreaterThan(node(stepKey('late')).y);
    expect(layout.slots).toEqual(expect.arrayContaining([
      expect.objectContaining({ list: { kind: 'branch', stepId: 'parallel', branchId: 'empty' }, index: 0, open: true }),
      expect.objectContaining({ list: { kind: 'branch', stepId: 'parallel', branchId: 'busy' }, index: 2, open: false }),
      expect.objectContaining({ list: { kind: 'path', stepId: 'choice', pathId: 'early' }, index: 1 }),
      expect.objectContaining({ list: { kind: 'root' }, index: 4, open: true }),
    ]));
    expect(layout.lines.some((line) => line.via === pathKey('choice', 'early') && line.to === stepKey('last'))).toBe(true);
    expect(layout.lines.every((line) => line.points.length >= 2)).toBe(true);
  });

  it('keeps terminal decision paths open and joins nested decisions in parallel branches', () => {
    const steps: AutomationStep[] = [{
      kind: 'parallel', id: 'parallel',
      branches: [
        { id: 'one', steps: [decision('nested')] },
        { id: 'two', steps: [wait('delay')] },
      ],
    }, decision('terminal')];
    const layout = layoutFlow(steps);
    expect(layout.nodes.map((node) => node.key)).toContain(joinKey('parallel'));
    expect(layout.slots).toEqual(expect.arrayContaining([
      expect.objectContaining({ list: { kind: 'path', stepId: 'terminal', pathId: 'early' }, index: 1, open: true }),
      expect.objectContaining({ list: { kind: 'path', stepId: 'terminal', pathId: OTHERWISE }, index: 0, open: true }),
    ]));
    expect(layout.lines.some((line) => line.key.startsWith('rejoin:nested'))).toBe(true);
  });

  it('rounds corners within the available segment length', () => {
    expect(linePath({ points: [{ x: 0, y: 0 }, { x: 0, y: 20 }] })).toBe('M 0 0 L 0 20');
    expect(linePath({ points: [{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 6, y: 10 }] }))
      .toBe('M 0 0 L 0 7 Q 0 10 3 10 L 6 10');
  });

  it('marks selected paths, skipped descendants, joins and travelled lines for a run', () => {
    const steps = [parallel('parallel'), decision('choice', [wait('late')]), cue('last')];
    const run: AutomationRunView = {
      runId: 'run', automationId: 'auto', startedAt: 1, endedAt: null, outcome: null,
      steps: { parallel: { status: 'done' }, choice: { status: 'running' }, morning: { status: 'failed', error: 'bad' }, last: { status: 'stopped' } },
      paths: { choice: 'early' },
    };
    expect(flowMarks(steps, null).size).toBe(0);
    const marks = flowMarks(steps, run);
    expect(marks.get(TRIGGER_KEY)).toBe('done');
    expect(marks.get(joinKey('parallel'))).toBe('done');
    expect(marks.get(stepKey('choice'))).toBe('done');
    expect(marks.get(pathKey('choice', 'early'))).toBe('done');
    expect(marks.get(stepKey('late'))).toBe('skipped');
    expect(marks.get(stepKey('morning'))).toBe('failed');
    expect(isLineTravelled({ key: '', points: [], to: null }, marks)).toBe(false);
    expect(isLineTravelled({ key: '', points: [], to: stepKey('late') }, marks)).toBe(false);
    expect(isLineTravelled({ key: '', points: [], to: stepKey('last'), via: pathKey('choice', 'early') }, marks)).toBe(true);
    expect(isLineTravelled({ key: '', points: [], to: stepKey('last'), via: pathKey('choice', OTHERWISE) }, marks)).toBe(false);
    const undecided = flowMarks(steps, { ...run, steps: {}, paths: {} });
    expect(undecided.get(joinKey('parallel'))).toBe('idle');
    expect(undecided.get(pathKey('choice', 'early'))).toBe('idle');
  });
});

describe('automation progress store', () => {
  it('tracks concurrent runs, ignores stale events and retains the latest result until cleared', () => {
    const store = createAutomationProgressStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    expect(store.get('auto')).toBeNull();
    store.push({ type: 'step', runId: 'unknown', stepId: 'step', status: 'done' });
    expect(listener).not.toHaveBeenCalled();
    store.push({ type: 'started', runId: 'one', automationId: 'auto', at: 1 });
    store.push({ type: 'step', runId: 'one', stepId: 'wait', status: 'running', endsAt: 20 });
    store.push({ type: 'started', runId: 'two', automationId: 'auto', at: 2 });
    expect(store.get('auto')?.runId).toBe('two');
    const notifications = listener.mock.calls.length;
    store.push({ type: 'step', runId: 'one', stepId: 'other', status: 'done' });
    store.clear('auto');
    expect(listener).toHaveBeenCalledTimes(notifications);
    store.push({ type: 'ended', runId: 'two', outcome: 'cancelled', at: 3 });
    expect(store.get('auto')?.runId).toBe('one');
    store.push({ type: 'ended', runId: 'one', outcome: 'cancelled', at: 4 });
    expect(store.get('auto')).toMatchObject({ runId: 'two', outcome: 'cancelled' });
    store.push({ type: 'step', runId: 'two', stepId: 'late', status: 'done' });
    store.clear('auto');
    expect(store.get('auto')).toBeNull();
    unsubscribe();
    listener.mockClear();
    store.clear('missing');
    store.push({ type: 'started', runId: 'three', automationId: 'other', at: 5 });
    expect(listener).not.toHaveBeenCalled();
  });

  it('folds iteration, path and failure events and stops running marks on failure', () => {
    const store = createAutomationProgressStore();
    store.push({ type: 'started', runId: 'run', automationId: 'auto', at: 1 });
    store.push({ type: 'step', runId: 'run', stepId: 'wait', status: 'running' });
    store.push({ type: 'path', runId: 'run', stepId: 'decision', pathId: 'path' });
    store.push({ type: 'iteration', runId: 'run', iteration: 1 });
    expect(store.get('auto')).toMatchObject({ steps: {}, paths: {} });
    store.push({ type: 'step', runId: 'run', stepId: 'wait', status: 'running' });
    store.push({ type: 'step', runId: 'run', stepId: 'cue', status: 'failed', error: 'offline' });
    store.push({ type: 'ended', runId: 'run', outcome: 'failed', at: 9 });
    expect(store.get('auto')).toMatchObject({ outcome: 'failed', steps: { wait: { status: 'stopped' }, cue: { status: 'failed', error: 'offline' } } });
  });
});
