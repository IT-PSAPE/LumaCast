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
      icon={<SearchIcon size={12} strokeWidth={1.75} className="shrink-0" />}
    />
  );
}
