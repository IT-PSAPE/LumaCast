import { findStep, MIN_DECISION_PATHS, OTHERWISE } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import type { DraftStep } from './automation-draft';
import type { FlowSelection } from './screen-context';

/** Resolve the focused row independently of the inspector's current selection. */
export function focusedFlowSelection(target: Element | null, selection: FlowSelection | null): FlowSelection | null {
  if (!target) return null;
  const panel = target.closest<HTMLElement>('[data-shortcut-panel]');
  if (!panel || !['flow', 'steps'].includes(panel.dataset.shortcutPanel ?? '')) return null;
  if (target === panel) return selection;
  const node = target.closest<HTMLElement>('[data-flow-key]');
  if (node) {
    const { flowKind, flowStepId, flowPathId } = node.dataset;
    if (flowKind === 'trigger') return { kind: 'trigger' };
    if (flowKind === 'join') return null;
    if (flowKind === 'path' && flowStepId && flowPathId) return { kind: 'path', stepId: flowStepId, pathId: flowPathId };
    return flowStepId ? { kind: 'step', stepId: flowStepId } : null;
  }
  const path = target.closest<HTMLElement>('[data-automation-path-id]');
  if (path?.dataset.automationPathId && path.dataset.automationPathStepId) {
    return { kind: 'path', stepId: path.dataset.automationPathStepId, pathId: path.dataset.automationPathId };
  }
  const step = target.closest<HTMLElement>('[data-automation-step-id]')?.dataset.automationStepId;
  return step ? { kind: 'step', stepId: step } : null;
}

export function canRemoveFlowSelection(steps: DraftStep[], selection: FlowSelection | null): boolean {
  if (!selection || selection.kind === 'trigger') return false;
  const step = findStep(steps, selection.stepId);
  if (!step) return false;
  if (selection.kind === 'step') return true;
  return selection.pathId !== OTHERWISE && step.kind === 'decision'
    && step.paths.length > MIN_DECISION_PATHS && step.paths.some((path) => path.id === selection.pathId);
}

/** Keep keyboard focus on the duplicate once React has rendered it. */
export function focusDuplicatedStep(panel: Element | null, id: Id | null): void {
  if (!panel || !id) return;
  requestAnimationFrame(() => {
    if (!panel.isConnected) return;
    const row = [...panel.querySelectorAll<HTMLElement>('[data-flow-step-id], [data-automation-step-id]')]
      .find((element) => (element.dataset.flowStepId === id && element.dataset.flowKind !== 'join'
        && element.dataset.flowKind !== 'path') || element.dataset.automationStepId === id);
    row?.focus({ preventScroll: true });
  });
}
