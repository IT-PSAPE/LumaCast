import { reduceRunView, type AutomationProgressEvent, type AutomationRunView } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';

/** The displayed run of each automation, kept outside React so only its subscribers re-render. */
export interface AutomationProgressStore {
  subscribe: (listener: () => void) => () => void;
  get: (automationId: Id) => AutomationRunView | null;
  push: (event: AutomationProgressEvent) => void;
  clear: (automationId: Id) => void;
}

export function createAutomationProgressStore(): AutomationProgressStore {
  const latest = new Map<Id, AutomationRunView>();
  const active = new Map<Id, Map<string, AutomationRunView>>();
  const automationByRun = new Map<string, Id>();
  const listeners = new Set<() => void>();

  function get(automationId: Id): AutomationRunView | null {
    // Show the newest active run while any run can still be stopped.
    let current: AutomationRunView | null = null;
    for (const view of active.get(automationId)?.values() ?? []) current = view;
    return current ?? latest.get(automationId) ?? null;
  }

  function notify(): void {
    for (const listener of listeners) listener();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    get,
    push(event) {
      const automationId = automationByRun.get(event.runId);
      const view = event.type === 'started'
        ? null
        : automationId === undefined ? undefined : active.get(automationId)?.get(event.runId);
      if (view === undefined) return;
      const next = reduceRunView(view, event);
      if (!next || next === view) return;
      const previous = get(next.automationId);
      let runs = active.get(next.automationId);
      if (event.type === 'started') {
        if (!runs) {
          runs = new Map();
          active.set(next.automationId, runs);
        }
        runs.set(next.runId, next);
        automationByRun.set(next.runId, next.automationId);
        latest.set(next.automationId, next);
      } else {
        if (latest.get(next.automationId)?.runId === next.runId) latest.set(next.automationId, next);
        if (event.type === 'ended') {
          runs?.delete(next.runId);
          automationByRun.delete(next.runId);
          if (runs?.size === 0) active.delete(next.automationId);
        } else {
          runs?.set(next.runId, next);
        }
      }
      if (previous !== get(next.automationId)) notify();
    },
    clear(automationId) {
      if (active.has(automationId) || !latest.delete(automationId)) return;
      notify();
    },
  };
}
