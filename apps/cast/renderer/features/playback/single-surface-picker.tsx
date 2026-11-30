import { CaretDown } from '@phosphor-icons/react';
import { useWorkbench } from '../../contexts/workbench-context';
import { Button, DropdownMenu } from '@lumacast/ui';
import type { ProgramSurfaceKind } from '../../types/ui';
import { SURFACE_LABELS, SURFACE_ORDER } from './surface-constants';

// Surface picker shown in the program header when in single-view mode. It names
// the one surface the rest of the panel drives.
export function SingleSurfacePicker() {
  const {
    state: { programSingleSurface },
    actions: { setProgramSingleSurface },
  } = useWorkbench();

  function handleSurfacePick(surface: ProgramSurfaceKind) {
    setProgramSingleSurface(surface);
  }

  return (
    <DropdownMenu
      align="end"
      trigger={(
        <Button size="sm" className="ml-auto min-w-0">
          <span className="truncate">{SURFACE_LABELS[programSingleSurface]}</span>
          <CaretDown className="size-icon-sm shrink-0 text-tertiary" />
        </Button>
      )}
      entries={SURFACE_ORDER.map((kind) => ({ id: kind, label: SURFACE_LABELS[kind], onSelect: () => handleSurfacePick(kind) }))}
    />
  );
}
