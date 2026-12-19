import { useCallback, type ReactNode } from 'react';
import { OTHERWISE, type StepListRef } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import { EmptyState, Label, ListRow, type ListRowSurfaceProps } from '@lumacast/ui';
import { SortableList, useSortableOrder, type SortableOrderCommit } from '@renderer/components/layout/sortable-list';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useAutomation } from '../../features/automation';
import type { DraftStep } from './automation-draft';
import { useAutomationEditorScreen, type FlowSelection } from './screen-context';
import { SortableStepRow } from './sortable-step-row';
import { BranchIcon, DecisionIcon, StepIcon, TriggerIcon } from './step-icon';
import { branchName, describePath, describeStep, STEP_WORDS, TRIGGER_WHEN } from './step-text';

const stepId = (step: DraftStep) => step.id;

function isSelected(selection: FlowSelection | null, target: FlowSelection): boolean {
  if (selection?.kind !== target.kind) return false;
  if (target.kind === 'step') return selection.kind === 'step' && selection.stepId === target.stepId;
  if (target.kind === 'path') return selection.kind === 'path' && selection.stepId === target.stepId && selection.pathId === target.pathId;
  return true;
}

/** A row that is not a step of its own: the trigger, a branch, a path. It cannot be dragged. */
function PlainRow({ icon, label, selected, onSelect, surfaceProps }: { icon: ReactNode; label: string; selected: boolean; onSelect: () => void; surfaceProps?: ListRowSurfaceProps }) {
  return (
    <ListRow density="compact" selected={selected} onClick={onSelect} title={label} surfaceProps={surfaceProps}>
      <ListRow.Leading><span aria-hidden="true" className="flex *:size-icon-md">{icon}</span></ListRow.Leading>
      <ListRow.Content><Label.md>{label}</Label.md></ListRow.Content>
    </ListRow>
  );
}

function StepNode({ step }: { step: DraftStep }) {
  const { state: { selection, isRunning }, actions: { select } } = useAutomationEditorScreen();
  const { overlays, stages, mediaAssets, automations } = useProjectContent();
  const label = describeStep(step, { overlays, stages, mediaAssets, automations });
  const selectStep = () => { select({ kind: 'step', stepId: step.id }); };

  let inside: ReactNode = null;
  if (step.kind === 'parallel') {
    inside = (
      <div className="flex flex-col gap-0.5 pl-3">
        {step.branches.map((branch, index) => (
          <div key={branch.id} className="flex flex-col gap-0.5">
            <PlainRow icon={<BranchIcon />} label={branchName(index)} selected={false} onSelect={selectStep} />
            <StepList list={{ kind: 'branch', stepId: step.id, branchId: branch.id }} steps={branch.steps} />
          </div>
        ))}
      </div>
    );
  } else if (step.kind === 'decision') {
    const paths: { id: Id; label: string; steps: DraftStep[] }[] = [
      ...step.paths.map((path) => ({ id: path.id, label: describePath(path.when), steps: path.steps })),
      { id: OTHERWISE, label: STEP_WORDS.otherwise, steps: step.otherwise },
    ];
    inside = (
      <div className="flex flex-col gap-0.5 pl-3">
        {paths.map((path) => (
          <div key={path.id} className="flex flex-col gap-0.5">
            <PlainRow
              icon={<DecisionIcon />}
              label={path.label}
              selected={isSelected(selection, { kind: 'path', stepId: step.id, pathId: path.id })}
              onSelect={() => { select({ kind: 'path', stepId: step.id, pathId: path.id }); }}
              surfaceProps={{ 'data-automation-path-step-id': step.id, 'data-automation-path-id': path.id }}
            />
            <StepList list={{ kind: 'path', stepId: step.id, pathId: path.id }} steps={path.steps} />
          </div>
        ))}
      </div>
    );
  }

  return (
    <SortableStepRow
      id={step.id}
      icon={<StepIcon step={step} />}
      label={label}
      isSelected={isSelected(selection, { kind: 'step', stepId: step.id })}
      disabled={isRunning}
      onSelect={selectStep}
    >
      {inside}
    </SortableStepRow>
  );
}

/** One list of steps, with its own drag and drop: a step only moves within the list it is in. */
function StepList({ list, steps, root = false }: { list: StepListRef; steps: DraftStep[]; root?: boolean }) {
  const { state: { isRunning }, actions: { reorderSteps } } = useAutomationEditorScreen();
  const commit = useCallback(({ orderedIds }: SortableOrderCommit) => { reorderSteps(list, orderedIds); }, [list, reorderSteps]);
  const { items, dnd } = useSortableOrder({ items: steps, getId: stepId, commit, disabled: isRunning });
  if (steps.length === 0) return null;
  return (
    <SortableList.Root {...dnd}>
      <div className={root ? 'flex flex-col gap-0.5' : 'flex flex-col gap-0.5 pl-3'}>
        {items.map((step) => <StepNode key={step.id} step={step} />)}
      </div>
    </SortableList.Root>
  );
}

const ROOT: StepListRef = { kind: 'root' };

/** The automation as an outline: its trigger, then every step in the order they run. */
export function AutomationEditorStepsPanel() {
  const { state: { currentAutomation, steps, selection }, actions: { select } } = useAutomationEditorScreen();
  const { actions: { getBindingsForAutomation } } = useAutomation();

  if (!currentAutomation) {
    return (
      <div data-shortcut-panel="steps" tabIndex={-1} role="group" aria-label="Automation steps">
        <EmptyState.Root fill data-ui-region="steps-panel">
          <EmptyState.Title>No automation selected.</EmptyState.Title>
        </EmptyState.Root>
      </div>
    );
  }

  const first = getBindingsForAutomation(currentAutomation.id)[0];
  return (
    <div data-ui-region="steps-panel" data-shortcut-panel="steps" tabIndex={-1} role="group" aria-label="Automation steps" className="flex w-full flex-col gap-0.5 focus-visible:outline focus-visible:outline-focus-ring">
      <PlainRow
        icon={<TriggerIcon />}
        label={first ? TRIGGER_WHEN[first.triggerType] : 'Choose a trigger'}
        selected={isSelected(selection, { kind: 'trigger' })}
        onSelect={() => { select({ kind: 'trigger' }); }}
      />
      <StepList list={ROOT} steps={steps} root />
    </div>
  );
}
