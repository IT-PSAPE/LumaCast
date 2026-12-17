import { countSteps, findStep, OTHERWISE } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import { useConfirm } from '@lumacast/ui';
import { useAutomationEditorScreen } from './screen-context';
import { branchName, pathName } from './step-text';

const inside = (count: number, where: string): string => (count === 1 ? `The step ${where} will be removed too.` : `The ${count} steps ${where} will be removed too.`);

/** Removes a part of the flow, and asks first when the steps inside it would go with it. */
export function useConfirmRemoveStep() {
  const confirm = useConfirm();
  const { state: { steps }, actions } = useAutomationEditorScreen();

  async function ask(title: string, count: number, where: string): Promise<boolean> {
    return count === 0 || confirm({ title, description: inside(count, where), confirmLabel: 'Remove', tone: 'danger' });
  }

  return {
    async removeStep(stepId: Id): Promise<void> {
      const step = findStep(steps, stepId);
      if (!step) return;
      if (step.kind === 'parallel' && !await ask('Remove this parallel?', countSteps([step]) - 1, 'in its branches')) return;
      if (step.kind === 'decision' && !await ask('Remove this decision?', countSteps([step]) - 1, 'on its paths')) return;
      actions.removeStep(stepId);
    },
    async removeBranch(stepId: Id, branchId: Id): Promise<void> {
      const step = findStep(steps, stepId);
      if (step?.kind !== 'parallel') return;
      const index = step.branches.findIndex((branch) => branch.id === branchId);
      if (index < 0 || !await ask(`Remove ${branchName(index)}?`, countSteps(step.branches[index].steps), 'in it')) return;
      actions.removeBranch(stepId, branchId);
    },
    async removePath(stepId: Id, pathId: Id): Promise<void> {
      const step = findStep(steps, stepId);
      if (step?.kind !== 'decision' || pathId === OTHERWISE) return;
      const path = step.paths.find((candidate) => candidate.id === pathId);
      if (!path || !await ask(`Remove “${pathName(step, pathId)}”?`, countSteps(path.steps), 'on it')) return;
      actions.removePath(stepId, pathId);
    },
  };
}
