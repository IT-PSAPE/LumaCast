import { describe, expect, it } from 'vitest';
import { reduceRunView, type AutomationProgressEvent, type AutomationRunView } from '../../../../packages/automation/src/run-view';

function fold(events: AutomationProgressEvent[], from: AutomationRunView | null = null): AutomationRunView | null {
  return events.reduce(reduceRunView, from);
}

const started: AutomationProgressEvent = { type: 'started', runId: 'r1', automationId: 'a1', at: 1_000 };

describe('reduceRunView', () => {
  it('starts a fresh view', () => {
    expect(fold([started])).toEqual({ runId: 'r1', automationId: 'a1', startedAt: 1_000, endedAt: null, outcome: null, steps: {}, paths: {} });
  });

  it('replaces an older run with a new start', () => {
    const view = fold([started, { type: 'step', runId: 'r1', stepId: 's', status: 'done' }, { type: 'started', runId: 'r2', automationId: 'a1', at: 2_000 }]);
    expect(view).toMatchObject({ runId: 'r2', startedAt: 2_000, steps: {} });
  });

  it('marks steps and records the path a decision took', () => {
    const view = fold([
      started,
      { type: 'step', runId: 'r1', stepId: 'w', status: 'running', endsAt: 1_500 },
      { type: 'step', runId: 'r1', stepId: 'p', status: 'running' },
      { type: 'step', runId: 'r1', stepId: 'c', status: 'failed', error: 'boom' },
      { type: 'step', runId: 'r1', stepId: 'k', status: 'done' },
      { type: 'path', runId: 'r1', stepId: 'd', pathId: 'otherwise' },
    ]);
    expect(view?.steps).toEqual({
      w: { status: 'running', endsAt: 1_500 },
      p: { status: 'running' },
      c: { status: 'failed', error: 'boom' },
      k: { status: 'done' },
    });
    expect(view?.paths).toEqual({ d: 'otherwise' });
  });

  it('replaces a running mark with done', () => {
    const view = fold([started, { type: 'step', runId: 'r1', stepId: 'w', status: 'running', endsAt: 5 }, { type: 'step', runId: 'r1', stepId: 'w', status: 'done' }]);
    expect(view?.steps).toEqual({ w: { status: 'done' } });
  });

  it('returns the same view for another run id, and null stays null', () => {
    const view = fold([started]);
    expect(reduceRunView(view, { type: 'step', runId: 'other', stepId: 's', status: 'done' })).toBe(view);
    expect(reduceRunView(view, { type: 'ended', runId: 'other', outcome: 'finished', at: 9 })).toBe(view);
    expect(reduceRunView(null, { type: 'step', runId: 'r1', stepId: 's', status: 'done' })).toBeNull();
  });

  it('clears marks and paths when a loop starts again', () => {
    const marked = fold([started, { type: 'step', runId: 'r1', stepId: 's', status: 'done' }, { type: 'path', runId: 'r1', stepId: 'd', pathId: 'x' }]);
    const again = reduceRunView(marked, { type: 'iteration', runId: 'r1', iteration: 1 });
    expect(again).toMatchObject({ runId: 'r1', startedAt: 1_000, steps: {}, paths: {} });
    expect(marked?.steps).toEqual({ s: { status: 'done' } }); // the old view is not mutated
  });

  it('leaves the first pass alone', () => {
    const marked = fold([started, { type: 'step', runId: 'r1', stepId: 's', status: 'done' }]);
    expect(reduceRunView(marked, { type: 'iteration', runId: 'r1', iteration: 0 })).toBe(marked);
  });

  it.each(['failed', 'cancelled'] as const)('turns a step still running into stopped when the run %s', (outcome) => {
    const view = fold([
      started,
      { type: 'step', runId: 'r1', stepId: 'w', status: 'running', endsAt: 5 },
      { type: 'step', runId: 'r1', stepId: 'k', status: 'done' },
      { type: 'step', runId: 'r1', stepId: 'c', status: 'failed', error: 'boom' },
      { type: 'ended', runId: 'r1', outcome, at: 1_200 },
    ]);
    expect(view).toMatchObject({ endedAt: 1_200, outcome });
    expect(view?.steps).toEqual({ w: { status: 'stopped' }, k: { status: 'done' }, c: { status: 'failed', error: 'boom' } });
  });

  it('keeps marks as they are when the run finished', () => {
    const view = fold([started, { type: 'step', runId: 'r1', stepId: 'k', status: 'done' }, { type: 'ended', runId: 'r1', outcome: 'finished', at: 1_100 }]);
    expect(view).toMatchObject({ endedAt: 1_100, outcome: 'finished', steps: { k: { status: 'done' } } });
  });
});
