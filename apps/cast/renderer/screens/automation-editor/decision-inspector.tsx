import { useCallback } from 'react';
import { MIN_DECISION_PATHS } from '@lumacast/automation';
import { Body, Button, DotsSixVertical, InspectorSection, Label, Plus, X } from '@lumacast/ui';
import { SortableList, useSortableItem, useSortableOrder, type SortableOrderCommit } from '@renderer/components/layout/sortable-list';
import type { DraftPath, DraftStep } from './automation-draft';
import { PathFields } from './path-fields';
import { useAutomationEditorScreen } from './screen-context';
import { STEP_WORDS } from './step-text';
import { useConfirmRemoveStep } from './use-confirm-remove-step';

type Decision = Extract<DraftStep, { kind: 'decision' }>;

const pathId = (path: DraftPath) => path.id;

function PathRow({ step, path }: { step: Decision; path: DraftPath }) {
  const { actions: { updatePath } } = useAutomationEditorScreen();
  const confirmRemove = useConfirmRemoveStep();
  const { containerRef, containerStyle, handleProps } = useSortableItem(path.id);
  return (
    <div ref={containerRef} style={containerStyle} className="flex items-start gap-1">
      <span className="flex h-control-md shrink-0 items-center">
        <Button.Icon {...handleProps} variant="ghost" size="sm" label="Reorder path" className="cursor-grab">
          <DotsSixVertical />
        </Button.Icon>
      </span>
      <div className="min-w-0 flex-1">
        <PathFields when={path.when} onChange={(when) => { updatePath(step.id, path.id, when); }} />
      </div>
      <span className="flex h-control-md shrink-0 items-center">
        <Button.Icon
          variant="ghost"
          size="sm"
          label="Remove path"
          disabled={step.paths.length <= MIN_DECISION_PATHS}
          onClick={() => { void confirmRemove.removePath(step.id, path.id); }}
        >
          <X />
        </Button.Icon>
      </span>
    </div>
  );
}

export function DecisionInspector({ step }: { step: Decision }) {
  const { actions: { addPath, reorderPaths } } = useAutomationEditorScreen();
  const commit = useCallback(({ orderedIds }: SortableOrderCommit) => { reorderPaths(step.id, orderedIds); }, [reorderPaths, step.id]);
  const { items: paths, dnd } = useSortableOrder({ items: step.paths, getId: pathId, commit });

  return (
    <InspectorSection id="paths">
      <InspectorSection.Header>Paths</InspectorSection.Header>
      <InspectorSection.Body>
        <SortableList.Root {...dnd}>
          {paths.map((path) => <PathRow key={path.id} step={step} path={path} />)}
        </SortableList.Root>
        <div className="flex min-h-control-md items-center justify-between gap-2">
          <Label.sm tone="secondary">{STEP_WORDS.otherwise}</Label.sm>
          <Body.sm tone="muted">Always last</Body.sm>
        </div>
        <Button fullWidth onClick={() => { addPath(step.id); }}><Plus className="size-icon-md" />Add path</Button>
      </InspectorSection.Body>
    </InspectorSection>
  );
}
