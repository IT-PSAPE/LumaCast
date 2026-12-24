import { MagnifyingGlass as SearchIcon } from '@phosphor-icons/react';
import { TextField } from '@lumacast/ui';
import { useBinControls } from './bin-controls-context';

export function BinControlsSearchField({ placeholder }: { placeholder: string }) {
  const { state, actions } = useBinControls();
  return (
    <TextField
      ref={actions.searchRef}
      value={state.searchValue}
      onValueChange={actions.onSearchChange}
      placeholder={placeholder}
      aria-label="Search"
      size="sm"
      className="flex-1"
    ><span className="order-first flex shrink-0 items-center text-tertiary"><SearchIcon className="size-icon-sm" /></span></TextField>
  );
}
