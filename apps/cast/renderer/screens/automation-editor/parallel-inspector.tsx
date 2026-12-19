import { countSteps, MIN_PARALLEL_BRANCHES } from '@lumacast/automation';
import { Body, Button, InspectorSection, Label, Plus, X } from '@lumacast/ui';
import type { DraftStep } from './automation-draft';
import { useAutomationEditorScreen } from './screen-context';
import { branchName } from './step-text';
import { useConfirmRemoveStep } from './use-confirm-remove-step';

const describeCount = (count: number): string => (count === 0 ? 'Empty' : count === 1 ? '1 step' : `${count} steps`);

export function ParallelInspector({ step }: { step: Extract<DraftStep, { kind: 'parallel' }> }) {
  const { actions: { addBranch } } = useAutomationEditorScreen();
  const confirmRemove = useConfirmRemoveStep();
  return (
    <InspectorSection id="branches">
      <InspectorSection.Header>Branches</InspectorSection.Header>
      <InspectorSection.Body>
        {step.branches.map((branch, index) => (
          <div key={branch.id} className="flex min-h-control-md items-center gap-2 rounded-control bg-tertiary pl-3 pr-1">
            <Label.sm tone="primary" className="min-w-0 truncate">{branchName(index)}</Label.sm>
            <Body.sm tone="muted" className="shrink-0">{describeCount(countSteps(branch.steps))}</Body.sm>
            <Button.Icon
              variant="ghost"
              size="sm"
              label="Remove branch"
              className="ml-auto"
              disabled={step.branches.length <= MIN_PARALLEL_BRANCHES}
              onClick={() => { void confirmRemove.removeBranch(step.id, branch.id); }}
            >
              <X />
            </Button.Icon>
          </div>
        ))}
        <Button fullWidth onClick={() => { addBranch(step.id); }}><Plus className="size-icon-md" />Add branch</Button>
      </InspectorSection.Body>
    </InspectorSection>
  );
}
