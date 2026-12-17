// What the runtime reports while an automation runs, and a pure fold of those
// events into the latest state of one run (ADR-0149). The runtime keeps no
// history; the app keeps the newest view per automation.
import type { Id } from '@lumacast/kernel';

export type AutomationRunOutcome = 'finished' | 'failed' | 'cancelled';

export type AutomationProgressEvent =
  | { type: 'started'; runId: string; automationId: Id; at: number }
  /** A loop starts again: every mark from the last pass clears. */
  | { type: 'iteration'; runId: string; iteration: number }
  /** `endsAt` is set for a wait only. */
  | { type: 'step'; runId: string; stepId: Id; status: 'running'; endsAt?: number }
  | { type: 'step'; runId: string; stepId: Id; status: 'done' }
  | { type: 'step'; runId: string; stepId: Id; status: 'failed'; error: string }
  /** The path a decision took; `OTHERWISE` for its last path. */
  | { type: 'path'; runId: string; stepId: Id; pathId: Id }
  | { type: 'ended'; runId: string; outcome: AutomationRunOutcome; at: number };

export type StepMark =
  | { status: 'running'; endsAt?: number }
  | { status: 'done' }
  | { status: 'failed'; error: string }
  /** Was still running when the run failed or was cancelled. */
  | { status: 'stopped' };

export interface AutomationRunView {
  runId: string;
  automationId: Id;
  startedAt: number;
  endedAt: number | null;
  outcome: AutomationRunOutcome | null;
  steps: Readonly<Record<Id, StepMark>>;
  paths: Readonly<Record<Id, Id>>;
}

/** Fold one event into a run's view. Events for another run leave the view as it is. */
export function reduceRunView(view: AutomationRunView | null, event: AutomationProgressEvent): AutomationRunView | null {
  if (event.type === 'started') {
    return { runId: event.runId, automationId: event.automationId, startedAt: event.at, endedAt: null, outcome: null, steps: {}, paths: {} };
  }
  if (!view || view.runId !== event.runId) return view;
  switch (event.type) {
    case 'iteration':
      // The first pass has nothing to clear.
      return event.iteration > 0 ? { ...view, steps: {}, paths: {} } : view;
    case 'step': {
      let mark: StepMark;
      if (event.status === 'running') mark = event.endsAt === undefined ? { status: 'running' } : { status: 'running', endsAt: event.endsAt };
      else if (event.status === 'failed') mark = { status: 'failed', error: event.error };
      else mark = { status: 'done' };
      return { ...view, steps: { ...view.steps, [event.stepId]: mark } };
    }
    case 'path':
      return { ...view, paths: { ...view.paths, [event.stepId]: event.pathId } };
    case 'ended': {
      const steps = event.outcome === 'finished' ? view.steps : stopRunning(view.steps);
      return { ...view, steps, endedAt: event.at, outcome: event.outcome };
    }
  }
}

function stopRunning(steps: Readonly<Record<Id, StepMark>>): Readonly<Record<Id, StepMark>> {
  const next: Record<Id, StepMark> = {};
  for (const [id, mark] of Object.entries(steps)) next[id] = mark.status === 'running' ? { status: 'stopped' } : mark;
  return next;
}
