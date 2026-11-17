import { Search as SearchIcon } from 'lucide-react';
import { TextField } from '@lumacast/ui';
import { useBinControls } from './bin-controls-context';

export function BinControlsSearchField({ placeholder }: { placeholder: string }) {
  const { state, actions } = useBinControls();
  return (
    <TextField
      value={state.searchValue}
      onValueChange={actions.onSearchChange}
      placeholder={placeholder}
      aria-label="Search"
      size="sm"
    ><span className="order-first flex shrink-0 items-center text-tertiary"><SearchIcon size={12} strokeWidth={1.75} /></span></TextField>
  );
}
