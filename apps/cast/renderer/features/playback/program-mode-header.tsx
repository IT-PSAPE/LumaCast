import { Rectangle, Rows, SquaresFour } from '@phosphor-icons/react';
import { Panel, SegmentedControl } from '@lumacast/ui';
import { useWorkbench } from '../../contexts/workbench-context';
import { SingleSurfacePicker } from './single-surface-picker';

const LAYOUTS = [
  { value: 'single', label: 'Single feed', icon: <Rectangle /> },
  { value: 'stack', label: 'Stacked feeds', icon: <Rows /> },
  { value: 'grid', label: 'Feed grid', icon: <SquaresFour /> },
] as const;

/** Chooses how the feeds are laid out and, when one is shown, which one. */
export function ProgramModeHeader() {
  const {
    state: { programMode, programGridDensity },
    actions: { setProgramMode, setProgramGridDensity },
  } = useWorkbench();
  const layout = programMode === 'single' ? 'single' : programGridDensity === 1 ? 'stack' : 'grid';

  function handleLayoutChange(next: string) {
    if (next === 'single') { setProgramMode('single'); return; }
    setProgramGridDensity(next === 'stack' ? 1 : 2);
    setProgramMode('all');
  }

  return (
    <Panel.Subheader>
      <SegmentedControl aria-label="Feed layout" value={layout} onValueChange={handleLayoutChange}>
        {LAYOUTS.map(({ value, label, icon }) => <SegmentedControl.Icon key={value} value={value} title={label} aria-label={label}>{icon}</SegmentedControl.Icon>)}
      </SegmentedControl>
      {programMode === 'single' ? <SingleSurfacePicker /> : null}
    </Panel.Subheader>
  );
}
