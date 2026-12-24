import type { GuideLine } from '@lumacast/composition';

export interface SnapBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TransformSnapResult {
  guides: GuideLine[];
  height: number;
  width: number;
  x: number;
  y: number;
}

interface AxisSnap {
  delta: number;
  line: GuideLine | null;
}

const SNAP_THRESHOLD = 8;
const NO_SNAP: AxisSnap = { delta: 0, line: null };

function edgePoints(box: SnapBox) {
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  return {
    x: [box.x, centerX, box.x + box.width],
    y: [box.y, centerY, box.y + box.height],
  };
}

function bestAxisDelta(current: number[], targets: number[], makeLine: (value: number) => GuideLine): AxisSnap {
  let bestDelta = 0;
  let bestAbsDelta = SNAP_THRESHOLD + 1;
  let bestLine: GuideLine | null = null;

  for (const source of current) {
    for (const target of targets) {
      const delta = target - source;
      const absDelta = Math.abs(delta);
      if (absDelta < bestAbsDelta && absDelta <= SNAP_THRESHOLD) {
        bestDelta = delta;
        bestAbsDelta = absDelta;
        bestLine = makeLine(target);
      }
    }
  }

  return { delta: bestDelta, line: bestLine };
}

function axisTargets(others: SnapBox[], axis: 'x' | 'y', stageSize: number): number[] {
  const targets = [0, stageSize / 2, stageSize];

  for (const candidate of others) {
    const points = edgePoints(candidate);
    targets.push(...points[axis]);
  }

  return targets;
}

function anchorTouchesEdge(anchor: string, edge: 'left' | 'right' | 'top' | 'bottom'): boolean {
  if (edge === 'left') return anchor.includes('left');
  if (edge === 'right') return anchor.includes('right');
  if (edge === 'top') return anchor.includes('top');
  return anchor.includes('bottom');
}

export function resolveSnap(box: SnapBox, others: SnapBox[], stageWidth: number, stageHeight: number): { x: number; y: number; guides: GuideLine[] } {
  const current = edgePoints(box);
  const targetX = axisTargets(others, 'x', stageWidth);
  const targetY = axisTargets(others, 'y', stageHeight);

  const xSnap = bestAxisDelta(current.x, targetX, (value) => ({ points: [value, 0, value, stageHeight], orientation: 'vertical' }));
  const ySnap = bestAxisDelta(current.y, targetY, (value) => ({ points: [0, value, stageWidth, value], orientation: 'horizontal' }));

  const guides: GuideLine[] = [];
  if (xSnap.line) guides.push(xSnap.line);
  if (ySnap.line) guides.push(ySnap.line);

  return { x: box.x + xSnap.delta, y: box.y + ySnap.delta, guides };
}

export function resolveTransformSnap(
  box: SnapBox, others: SnapBox[], stageWidth: number, stageHeight: number, anchor: string | null, keepRatio = false,
): TransformSnapResult {
  if (!anchor || anchor === 'rotater') {
    return { x: box.x, y: box.y, width: box.width, height: box.height, guides: [] };
  }

  const left = anchorTouchesEdge(anchor, 'left');
  const right = anchorTouchesEdge(anchor, 'right');
  const top = anchorTouchesEdge(anchor, 'top');
  const bottom = anchorTouchesEdge(anchor, 'bottom');
  const horizontal = left || right
    ? bestAxisDelta([left ? box.x : box.x + box.width], axisTargets(others, 'x', stageWidth),
      (value) => ({ points: [value, 0, value, stageHeight], orientation: 'vertical' }))
    : NO_SNAP;
  const vertical = top || bottom
    ? bestAxisDelta([top ? box.y : box.y + box.height], axisTargets(others, 'y', stageHeight),
      (value) => ({ points: [0, value, stageWidth, value], orientation: 'horizontal' }))
    : NO_SNAP;
  let width = Math.max(1, box.width + (left ? -horizontal.delta : horizontal.delta));
  let height = Math.max(1, box.height + (top ? -vertical.delta : vertical.delta));
  let guides = [horizontal.line, vertical.line];

  if (keepRatio) {
    // Only one side can be put on a guide exactly; the other follows from the ratio.
    const byWidth = horizontal.line !== null
      && (vertical.line === null || Math.abs(horizontal.delta) <= Math.abs(vertical.delta));
    if (byWidth) height = width * box.height / box.width;
    else if (vertical.line !== null) width = height * box.width / box.height;
    guides = [byWidth ? horizontal.line : vertical.line];
  }

  return {
    // The side opposite the handle stays put. A side the handle does not move grows both ways.
    x: left ? box.x + box.width - width : right ? box.x : box.x + (box.width - width) / 2,
    y: top ? box.y + box.height - height : bottom ? box.y : box.y + (box.height - height) / 2,
    width,
    height,
    guides: guides.filter((line): line is GuideLine => line !== null),
  };
}
