import { CUE_KIND_LABELS } from '@lumacast/automation';
import { Button, cn, DropdownMenu, Plus, type MenuEntry } from '@lumacast/ui';
import { CueIcon } from '../../features/automation';
import type { NewStep } from './screen-context';
import { DecisionIcon, ParallelIcon, WaitIcon } from './step-icon';
import { CUE_GROUPS, STEP_WORDS } from './step-text';

/** What can be added to a flow. Every + and every "Add step after" offers the same list. */
export function addStepEntries(onAdd: (step: NewStep) => void): MenuEntry[] {
  return [
    { heading: STEP_WORDS.cue },
    ...CUE_GROUPS.map(({ label, kinds }) => ({
      id: label,
      label,
      children: kinds.map((cueKind) => ({
        id: cueKind,
        label: CUE_KIND_LABELS[cueKind],
        icon: <CueIcon cue={{ kind: cueKind, payload: {} }} mediaAssets={[]} />,
        onSelect: () => onAdd({ kind: 'cue', cueKind }),
      })),
    })),
    { separator: true },
    { id: 'wait', label: STEP_WORDS.wait, icon: <WaitIcon />, onSelect: () => onAdd({ kind: 'wait' }) },
    { id: 'parallel', label: STEP_WORDS.parallel, icon: <ParallelIcon />, onSelect: () => onAdd({ kind: 'parallel' }) },
    { id: 'decision', label: STEP_WORDS.decision, icon: <DecisionIcon />, onSelect: () => onAdd({ kind: 'decision' }) },
  ];
}

interface AddStepMenuProps {
  /** Always shown at the end of a flow. Anywhere else it shows when its line is pointed at or focused. */
  alwaysShown: boolean;
  onAdd: (step: NewStep) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function AddStepMenu({ alwaysShown, onAdd, open, onOpenChange }: AddStepMenuProps) {
  return (
    <DropdownMenu
      align="center"
      label="Add step"
      open={open}
      onOpenChange={onOpenChange}
      trigger={(
        <Button.Icon
          variant="default"
          size="sm"
          label="Add step"
          className={cn(!alwaysShown && 'opacity-0 transition-opacity before:absolute before:-inset-x-6 before:inset-y-0 hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100')}
        >
          <Plus />
        </Button.Icon>
      )}
      entries={addStepEntries(onAdd)}
    />
  );
}
