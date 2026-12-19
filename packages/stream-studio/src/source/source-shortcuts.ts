import type { Dispatch, SetStateAction } from 'react';
import type { StreamSource } from '@lumacast/stream-model';

/** Source actions exposed to focused keyboard and native menu commands. */
export interface SourceShortcutActions {
  selectedSourceIds: string[];
  selectedSource: StreamSource | null;
  selectAllSources: () => void;
  selectCanvasSources: () => void;
  clearSourceSelection: () => void;
  collapsedGroupIds: string[];
  canGroupSelectedSources: boolean;
  setSourceMenuOpen: Dispatch<SetStateAction<boolean>>;
  sourceClipboardAvailable: boolean;
  fitSource: (source: StreamSource) => void;
  centerSource: (source: StreamSource) => void;
  resetSourceTransform: (source: StreamSource) => void;
  stretchSource: (source: StreamSource) => void;
  removeSelectedSource: () => void;
  nudgeSelectedSources: (dx: number, dy: number, historyGroup?: string) => void;
  resizeSelectedSources: (dw: number, dh: number, historyGroup?: string) => void;
  copySelectedSource: (sourceId?: string) => void;
  canCutSelectedSource: boolean;
  cutSelectedSource: () => void;
  duplicateSelectedSource: () => Promise<void>;
  pasteSource: () => Promise<void>;
  groupSelectedSources: () => void;
  ungroupSelectedSource: (sourceId?: string) => void;
}
