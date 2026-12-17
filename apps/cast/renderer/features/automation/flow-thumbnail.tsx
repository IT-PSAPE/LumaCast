import { useMemo } from 'react';
import type { AutomationStep } from '@lumacast/automation';
import { cn } from '@lumacast/ui';
import { FLOW_CARD_HEIGHT, FLOW_CARD_WIDTH, FLOW_LABEL_HEIGHT, FLOW_TRIGGER_WIDTH, layoutFlow, linePath } from './flow-layout';

// A small flow keeps the same size of card as a large one, so thumbnails can be compared.
const MIN_WIDTH = 1120;
const MIN_HEIGHT = 560;
const MARGIN = 64;

/** An automation's own shape: where it starts, what runs side by side, and where it splits. */
export function FlowThumbnail({ steps }: { steps: readonly AutomationStep[] }) {
  const layout = useMemo(() => layoutFlow(steps), [steps]);
  const width = Math.max(MIN_WIDTH, layout.width + MARGIN * 2);
  const height = Math.max(MIN_HEIGHT, layout.height + MARGIN * 2);
  return (
    <svg
      aria-hidden="true"
      className="absolute inset-0 size-full bg-tertiary text-tertiary"
      viewBox={`${(layout.width - width) / 2} ${(layout.height - height) / 2} ${width} ${height}`}
    >
      {layout.lines.map((line) => line.to && (
        <path key={line.key} d={linePath(line)} fill="none" stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      ))}
      {layout.nodes.map((node) => {
        // Labels are too small to read here, so the line runs on through them.
        if (node.kind !== 'trigger' && node.kind !== 'cue' && node.kind !== 'decision') {
          return <path key={node.key} d={`M ${node.x} ${node.y} v ${FLOW_LABEL_HEIGHT}`} stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke" />;
        }
        const cardWidth = node.kind === 'trigger' ? FLOW_TRIGGER_WIDTH : FLOW_CARD_WIDTH;
        return (
          <rect
            key={node.key}
            className={cn('fill-current', node.kind === 'trigger' && 'text-brand')}
            x={node.x - cardWidth / 2}
            y={node.y}
            width={cardWidth}
            height={FLOW_CARD_HEIGHT}
            rx={8}
          />
        );
      })}
    </svg>
  );
}
