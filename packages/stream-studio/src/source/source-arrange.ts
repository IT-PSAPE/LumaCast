import { flattenSourceNodes, type StreamSource } from '@lumacast/stream-model';
import { isSourceTransformableInTree, selectedSourceRoots, translateSourceSelection } from './source-selection';
import { sourceBoundsForSelection, type SourceBounds, type SourceSize } from './source-transform';

export type SourceOrder = 'front' | 'forward' | 'backward' | 'back';
export type SourceAlignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type SourceDistribution = 'horizontal' | 'vertical';

/** Moves the selection through its siblings, back to front, at every group level. Selected siblings keep their own order. */
export function orderSourceSelection(sources: readonly StreamSource[], selectedIds: readonly string[], order: SourceOrder): StreamSource[] {
  const isSelected = (source: StreamSource) => selectedIds.includes(source.id);
  let next = sources.map((source) => {
    if (source.kind !== 'group' || isSelected(source)) return source;
    const children = orderSourceSelection(source.children ?? [], selectedIds, order);
    return children.every((child, index) => child === source.children?.[index]) ? source : { ...source, children };
  });
  const rest = next.filter((source) => !isSelected(source));
  if (order === 'front') next = [...rest, ...next.filter(isSelected)];
  else if (order === 'back') next = [...next.filter(isSelected), ...rest];
  else {
    const direction = order === 'forward' ? 1 : -1;
    for (let step = 1; step < next.length; step += 1) {
      const index = order === 'forward' ? next.length - 1 - step : step;
      const [source, neighbour] = [next[index]!, next[index + direction]!];
      if (isSelected(source) && !isSelected(neighbour)) [next[index], next[index + direction]] = [neighbour, source];
    }
  }
  return next;
}

/** The selected sources that can move, each with the bounds of what moves in it. */
export function movableSelection(sources: readonly StreamSource[], selectedIds: readonly string[]): Array<{ id: string; bounds: SourceBounds }> {
  return selectedSourceRoots(sources, selectedIds).flatMap((root) => {
    const bounds = sourceBoundsForSelection(flattenSourceNodes([root])
      .filter((source) => source.kind !== 'group' && isSourceTransformableInTree(sources, source.id))
      .map((source) => source.transform));
    return bounds ? [{ id: root.id, bounds }] : [];
  });
}

/** Lines the selection up with itself, or a single source with the canvas. */
export function alignSourceSelection(
  sources: readonly StreamSource[], selectedIds: readonly string[], alignment: SourceAlignment, canvas: SourceSize,
): StreamSource[] {
  const items = movableSelection(sources, selectedIds);
  const edges = items.length < 2
    ? { left: 0, top: 0, right: canvas.width, bottom: canvas.height }
    : {
      left: Math.min(...items.map(({ bounds }) => bounds.left)), top: Math.min(...items.map(({ bounds }) => bounds.top)),
      right: Math.max(...items.map(({ bounds }) => bounds.right)), bottom: Math.max(...items.map(({ bounds }) => bounds.bottom)),
    };
  const offset = ({ left, top, right, bottom }: SourceBounds): readonly [number, number] => ({
    left: [edges.left - left, 0], center: [(edges.left + edges.right - left - right) / 2, 0], right: [edges.right - right, 0],
    top: [0, edges.top - top], middle: [0, (edges.top + edges.bottom - top - bottom) / 2], bottom: [0, edges.bottom - bottom],
  } as const)[alignment];
  return items.reduce<StreamSource[]>((current, { id, bounds }) => translateSourceSelection(current, [id], ...offset(bounds)), [...sources]);
}

/** Puts equal gaps between three or more sources; the outer two stay where they are. */
export function distributeSourceSelection(
  sources: readonly StreamSource[], selectedIds: readonly string[], direction: SourceDistribution,
): StreamSource[] {
  const [start, end] = direction === 'horizontal' ? ['left', 'right'] as const : ['top', 'bottom'] as const;
  const items = movableSelection(sources, selectedIds).sort((a, b) => a.bounds[start] - b.bounds[start]);
  if (items.length < 3) return [...sources];
  const size = ({ bounds }: typeof items[number]) => bounds[end] - bounds[start];
  const gap = (items.at(-1)!.bounds[end] - items[0]!.bounds[start] - items.reduce((sum, item) => sum + size(item), 0)) / (items.length - 1);
  let position = items[0]!.bounds[start];
  return items.reduce<StreamSource[]>((current, item) => {
    const offset = position - item.bounds[start];
    position += size(item) + gap;
    return direction === 'horizontal'
      ? translateSourceSelection(current, [item.id], offset, 0) : translateSourceSelection(current, [item.id], 0, offset);
  }, [...sources]);
}
