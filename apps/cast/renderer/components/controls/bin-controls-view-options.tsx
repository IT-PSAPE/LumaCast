import { Grid2x2, List } from 'lucide-react';
import { DropdownMenu, Slider, Field } from '@lumacast/ui';
import { useBinControls } from './bin-controls-context';

export function BinControlsViewOptions() {
  const { state, actions } = useBinControls();
  const grid = state.viewMode === 'grid' ? state.grid : null;

  // No leading separator: the host decides whether one is needed, since this
  // fragment is the whole menu in the program panel and an appended section in
  // the resource drawer.
  return (
    <>
      <DropdownMenu.Item label="Grid" icon={<Grid2x2 size={14} strokeWidth={1.5} />} onSelect={() => actions.onViewModeChange('grid')} />
      <DropdownMenu.Item label="List" icon={<List size={14} strokeWidth={1.5} />} onSelect={() => actions.onViewModeChange('list')} />
      {grid && (
        <>
          <DropdownMenu.Separator />
          <DropdownMenu.Row label="Grid size">
            <Field labelPlacement="inline">
              <Field.Label>Size</Field.Label>
              <Slider
                value={grid.value}
                min={grid.min}
                max={grid.max}
                step={grid.step}
                onValueChange={grid.onChange}
              >
                <Slider.Value>{grid.value}</Slider.Value>
              </Slider>
            </Field>
          </DropdownMenu.Row>
        </>
      )}
    </>
  );
}
