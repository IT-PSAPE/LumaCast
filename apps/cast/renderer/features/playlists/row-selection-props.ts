import type { PlaylistRow } from '@lumacast/composition';
import type { SelectionModifiers } from '@lumacast/selection';

export interface PlaylistSelectionProps {
  isMultiSelected?: boolean;
  onSelectionClick?: (rowId: string, event: SelectionModifiers) => boolean;
}

export interface PlaylistRowSelectionProps {
  isMultiSelected?: boolean;
  actionRows?: PlaylistRow[];
  onSelectionClick?: (rowId: string, event: SelectionModifiers) => boolean;
  onRemoveRows?: (rows: readonly PlaylistRow[]) => void | Promise<void>;
  onMoveRows?: (rows: readonly PlaylistRow[], direction: 'up' | 'down') => void | Promise<void>;
}
