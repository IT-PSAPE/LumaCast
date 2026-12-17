import { Fragment, type ReactNode } from 'react';
import { findStep, MIN_DECISION_PATHS, OTHERWISE } from '@lumacast/automation';
import { Button, EmptyState, InspectorHeading, Panel } from '@lumacast/ui';
import { Trash } from '@phosphor-icons/react';
import { EditorInspectorPanel } from '../shared/editor-inspector-panel';
import { useAutomationEditorScreen } from './screen-context';
import { AutomationInspector } from './automation-inspector';
import { CueInspector } from './cue-inspector';
import { DecisionInspector } from './decision-inspector';
import { ParallelInspector } from './parallel-inspector';
import { PathInspector } from './path-inspector';
import { DecisionIcon, ParallelIcon, StepIcon, TriggerIcon, WaitIcon } from './step-icon';
import { STEP_WORDS } from './step-text';
import { TriggerInspector } from './trigger-inspector';
import { useConfirmDeleteAutomation } from './use-confirm-delete-automation';
import { useConfirmRemoveStep } from './use-confirm-remove-step';
import { WaitInspector } from './wait-inspector';

function Bin({ label, onClick }: { label: string; onClick: () => void }) {
  return <Button.Icon variant="ghost" size="md" label={label} onClick={onClick}><Trash /></Button.Icon>;
}

export function AutomationEditorInspectorPanel() {
  const { state: { currentAutomation, steps, selection, hasPendingChanges, isPushingChanges }, actions: { saveChanges, deleteCurrentAutomation } } = useAutomationEditorScreen();
  const confirmDelete = useConfirmDeleteAutomation();
  const confirmRemove = useConfirmRemoveStep();

  if (!currentAutomation) {
    return (
      <Panel divider="start" data-ui-region="automation-inspector-panel">
        <EmptyState.Root fill>
          <EmptyState.Title>No automation selected</EmptyState.Title>
        </EmptyState.Root>
      </Panel>
    );
  }

  const step = selection && selection.kind !== 'trigger' ? findStep(steps, selection.stepId) : null;
  let panel: ReactNode;
  if (selection?.kind === 'trigger') {
    panel = (
      <Fragment key="trigger">
        <InspectorHeading icon={<TriggerIcon />} name={STEP_WORDS.trigger} />
        <TriggerInspector />
      </Fragment>
    );
  } else if (selection?.kind === 'step' && step) {
    const remove = (label: string) => <Bin label={label} onClick={() => { void confirmRemove.removeStep(step.id); }} />;
    panel = (
      <Fragment key={step.id}>
        {step.kind === 'cue' && <><InspectorHeading icon={<StepIcon step={step} />} name={STEP_WORDS.cue}>{remove('Remove cue')}</InspectorHeading><CueInspector step={step} /></>}
        {step.kind === 'wait' && <><InspectorHeading icon={<WaitIcon />} name={STEP_WORDS.wait}>{remove('Remove wait')}</InspectorHeading><WaitInspector step={step} /></>}
        {step.kind === 'parallel' && <><InspectorHeading icon={<ParallelIcon />} name={STEP_WORDS.parallel}>{remove('Remove parallel')}</InspectorHeading><ParallelInspector step={step} /></>}
        {step.kind === 'decision' && <><InspectorHeading icon={<DecisionIcon />} name={STEP_WORDS.decision}>{remove('Remove decision')}</InspectorHeading><DecisionInspector step={step} /></>}
      </Fragment>
    );
  } else if (selection?.kind === 'path' && step?.kind === 'decision' && (selection.pathId === OTHERWISE || step.paths.some((path) => path.id === selection.pathId))) {
    const { pathId } = selection;
    const canRemove = pathId !== OTHERWISE && step.paths.length > MIN_DECISION_PATHS;
    panel = (
      <Fragment key={pathId}>
        <InspectorHeading icon={<DecisionIcon />} name={pathId === OTHERWISE ? STEP_WORDS.otherwise : STEP_WORDS.path}>
          {canRemove && <Bin label="Remove path" onClick={() => { void confirmRemove.removePath(step.id, pathId); }} />}
        </InspectorHeading>
        <PathInspector step={step} pathId={pathId} />
      </Fragment>
    );
  } else {
    panel = (
      <Fragment key="automation">
        <InspectorHeading icon={<TriggerIcon />} name="Automation">
          {/* deleteCurrentAutomation → deleteAutomation rejects when the automation no longer
              exists (#214), which a delete can race with a concurrent delete.
              mutatePatch has already reported the failure, so absorb the rethrow
              here. */}
          <Bin label="Delete automation" onClick={() => { void confirmDelete(currentAutomation).then((ok) => { if (ok) return deleteCurrentAutomation(); }).catch(() => undefined); }} />
        </InspectorHeading>
        <AutomationInspector />
      </Fragment>
    );
  }

  return (
    <EditorInspectorPanel
      region="automation-inspector-panel"
      hasPendingChanges={hasPendingChanges}
      isPushingChanges={isPushingChanges}
      // saveChanges → updateAutomationFields/setAutomationSteps → updateAutomation rejects when
      // the automation no longer exists (#214); mutatePatch has already reported the
      // failure (#221), and EditorInspectorPanel absorbs the rethrow.
      onSave={saveChanges}
    >
      {panel}
    </EditorInspectorPanel>
  );
}
