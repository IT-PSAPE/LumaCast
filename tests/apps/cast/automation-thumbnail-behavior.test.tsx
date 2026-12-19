// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { AutomationStep } from '@lumacast/automation';
import { FlowThumbnail } from '../../../apps/cast/renderer/features/automation/flow-thumbnail';
import { FLOW_CARD_WIDTH, FLOW_TRIGGER_WIDTH, layoutFlow } from '../../../apps/cast/renderer/features/automation/flow-layout';

afterEach(cleanup);

it('draws the trigger, cards, branches and connectors from the same layout as the editor', () => {
  const steps: AutomationStep[] = [
    { id: 'wait', kind: 'wait', durationMs: 500 },
    { id: 'parallel', kind: 'parallel', branches: [
      { id: 'one', steps: [{ id: 'cue', kind: 'cue', cueId: 'look' }] },
      { id: 'two', steps: [{ id: 'decision', kind: 'decision', paths: [
        { id: 'before', when: { kind: 'before', time: '12:00' }, steps: [] },
      ], otherwise: [] }] },
    ] },
  ];
  const layout = layoutFlow(steps);
  const { container } = render(<FlowThumbnail steps={steps} />);
  const svg = container.querySelector('svg')!;
  expect(svg.getAttribute('aria-hidden')).toBe('true');
  expect(svg.querySelectorAll('rect')).toHaveLength(layout.nodes.filter((node) => ['trigger', 'cue', 'decision'].includes(node.kind)).length);
  expect(svg.querySelector('rect')?.getAttribute('width')).toBe(String(FLOW_TRIGGER_WIDTH));
  expect([...svg.querySelectorAll('rect')].some((rect) => rect.getAttribute('width') === String(FLOW_CARD_WIDTH))).toBe(true);
  expect(svg.querySelectorAll('path').length).toBe(
    layout.lines.filter((line) => line.to).length + layout.nodes.filter((node) => !['trigger', 'cue', 'decision'].includes(node.kind)).length,
  );
  const viewBox = svg.getAttribute('viewBox')!.split(' ').map(Number);
  expect(viewBox[2]).toBeGreaterThan(layout.width);
  expect(viewBox[3]).toBeGreaterThan(layout.height);
});
