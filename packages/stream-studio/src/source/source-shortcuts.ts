import type { Dispatch, SetStateAction } from 'react';
import type { StreamSource } from '@lumacast/stream-model';

/** Source actions exposed to focused keyboard and native menu commands. */
export interface SourceShortcutActions {
  selectedSourceIds: string[];
  selectedSource: StreamSource | null;
  selectAllSources: () => void;
  selectCanvasSources: () => void;
  clearSourceSelection: () => void;
  /** Selects the source next to the selected one on the canvas, or the first or last. */
  stepCanvasSelection: (step: 'previous' | 'next' | 'first' | 'last') => void;
  /** Set while a source's text or crop is open on the canvas. */
  canvasEdit: unknown;
  editSelectedSource: () => void;
  endCanvasEdit: () => void;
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
