import type { MenuEntry } from '@lumacast/ui';
import type { StreamSource } from '@lumacast/stream-model';
import type { SourceAlignment, SourceDistribution, SourceOrder } from '../source/source-arrange';
import type { WorkbenchDockFeatures } from './workbench-context';

const ORDERS: ReadonlyArray<[SourceOrder, string]> = [
  ['front', 'Bring to front'], ['forward', 'Bring forward'], ['backward', 'Send backward'], ['back', 'Send to back'],
];
const ALIGNMENTS: ReadonlyArray<[SourceAlignment, string]> = [
  ['left', 'Left'], ['center', 'Center'], ['right', 'Right'], ['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom'],
];
const DISTRIBUTIONS: ReadonlyArray<[SourceDistribution, string]> = [['horizontal', 'Horizontally'], ['vertical', 'Vertically']];

/**
 * The right-click menu of the source canvas: every source under the pointer, front to back, then the same entries and
 * order as the Show canvas.
 */
export function buildCanvasMenuEntries(
  sources: WorkbenchDockFeatures['sources'], movableCount: number, working: boolean, underPointer: readonly StreamSource[] = [],
): MenuEntry[] {
  const nothingSelected = sources.selectedSourceIds.length === 0;
  return [
    { id: 'select', label: 'Select', disabled: underPointer.length === 0,
      children: underPointer.map((source) => ({ id: `select.${source.id}`, label: source.name, checked: sources.selectedSourceIds.includes(source.id), onSelect: () => sources.selectSource(source.id) })) },
    { separator: true },
    ...ORDERS.map(([order, label]) => ({ id: `order.${order}`, label, disabled: nothingSelected, onSelect: () => sources.orderSelectedSources(order) })),
    { separator: true },
    { id: 'copy', label: 'Copy', disabled: nothingSelected, onSelect: () => sources.copySelectedSource() },
    { id: 'cut', label: 'Cut', disabled: !sources.canCutSelectedSource, onSelect: () => sources.cutSelectedSource() },
    { id: 'paste', label: 'Paste', disabled: !sources.sourceClipboardAvailable || working, onSelect: () => { void sources.pasteSource(); } },
    { id: 'duplicate', label: 'Duplicate', disabled: nothingSelected || working, onSelect: () => { void sources.duplicateSelectedSource(); } },
    { separator: true },
    { id: 'group', label: 'Group', disabled: !sources.canGroupSelectedSources, onSelect: () => sources.groupSelectedSources() },
    { id: 'ungroup', label: 'Ungroup', disabled: sources.selectedSourceIds.length !== 1 || sources.selectedSource?.kind !== 'group', onSelect: () => sources.ungroupSelectedSource() },
    { id: 'align', label: 'Align', disabled: movableCount === 0,
      children: ALIGNMENTS.map(([alignment, label]) => ({ id: `align.${alignment}`, label, onSelect: () => sources.alignSelectedSources(alignment) })) },
    { id: 'distribute', label: 'Distribute', disabled: movableCount < 3,
      children: DISTRIBUTIONS.map(([direction, label]) => ({ id: `distribute.${direction}`, label, onSelect: () => sources.distributeSelectedSources(direction) })) },
    { separator: true },
    { id: 'delete', label: 'Delete', danger: true, disabled: nothingSelected, onSelect: () => sources.removeSelectedSource() },
  ];
}
