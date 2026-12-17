import { reduceRunView, type AutomationProgressEvent, type AutomationRunView } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';

/** The newest run of each automation, kept outside React so a ticking run re-renders only what shows it. */
export interface AutomationProgressStore {
  subscribe: (listener: () => void) => () => void;
  get: (automationId: Id) => AutomationRunView | null;
  push: (event: AutomationProgressEvent) => void;
  clear: (automationId: Id) => void;
}

export function createAutomationProgressStore(): AutomationProgressStore {
  const views = new Map<Id, AutomationRunView>();
  const listeners = new Set<() => void>();

  function notify(): void {
    for (const listener of listeners) listener();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    get: (automationId) => views.get(automationId) ?? null,
    push(event) {
      const view = event.type === 'started' ? null : [...views.values()].find((candidate) => candidate.runId === event.runId);
      // An older run of the same automation: a newer one has taken its place.
      if (view === undefined) return;
      const next = reduceRunView(view, event);
      if (!next || next === view) return;
      views.set(next.automationId, next);
      notify();
    },
    clear(automationId) {
      const view = views.get(automationId);
      if (!view || view.outcome === null) return;
      views.delete(automationId);
      notify();
    },
  };
}
