import { SquaresFour } from '@phosphor-icons/react';
import { DropdownMenu, Slider, List } from '@lumacast/ui';
import { useBinControls } from './bin-controls-context';

export function BinControlsViewOptions() {
  const { state, actions } = useBinControls();
  const grid = state.viewMode === 'grid' ? state.grid : null;

  // No leading separator: the host decides whether one is needed, since this
  // fragment is the whole menu in the program panel and an appended section in
  // the resource drawer.
  return (
    <>
      <DropdownMenu.Item label="Grid" icon={<SquaresFour className="size-icon-md" />} onSelect={() => actions.onViewModeChange('grid')} />
      <DropdownMenu.Item label="List" icon={<List className="size-icon-md" />} onSelect={() => actions.onViewModeChange('list')} />
      {grid && (
        <>
          <DropdownMenu.Separator />
          <DropdownMenu.Row label="Grid size">
            <Slider
              label="Size"
              value={grid.value}
              min={grid.min}
              max={grid.max}
              step={grid.step}
              onValueChange={grid.onChange}
            >
              <Slider.Value>{grid.value}</Slider.Value>
            </Slider>
          </DropdownMenu.Row>
        </>
      )}
    </>
  );
}
