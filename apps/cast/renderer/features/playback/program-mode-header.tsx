import { Rectangle, SquaresFour } from '@phosphor-icons/react';
import { useWorkbench } from '../../contexts/workbench-context';
import { Button, Panel } from '@lumacast/ui';
import { SingleSurfacePicker } from './single-surface-picker';
import { GridDensityControl } from './grid-density-control';

// Program header that owns the single/all view toggle. The per-mode controls
// are explicit variants so each tree owns its own state shape.
export function ProgramModeHeader() {
  const {
    state: { programMode },
    actions: { setProgramMode },
  } = useWorkbench();

  function handleModeToggle() {
    setProgramMode(programMode === 'single' ? 'all' : 'single');
  }

  return (
    <Panel.Subheader>
      <Button.Icon
        variant="ghost"
        label={programMode === 'single' ? 'Switch to all program views' : 'Switch to single program view'}
        onClick={handleModeToggle}
      >
        {programMode === 'single' ? <Rectangle /> : <SquaresFour />}
      </Button.Icon>
      {programMode === 'single' ? <SingleSurfacePicker /> : <GridDensityControl />}
    </Panel.Subheader>
  );
}
