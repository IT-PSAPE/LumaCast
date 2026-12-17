import { describe, expect, it } from 'vitest';
import { OTHERWISE, reduceRunView, type AutomationProgressEvent, type AutomationRunView, type AutomationStep } from '@lumacast/automation';
import { FLOW_CARD_HEIGHT, flowMarks, isLineTravelled, joinKey, layoutFlow, linePath, pathKey, stepKey, TRIGGER_KEY } from '@renderer/features/automation/flow-layout';

const cue = (id: string): AutomationStep => ({ id, kind: 'cue', cueId: `cue-${id}` });
const wait = (id: string): AutomationStep => ({ id, kind: 'wait', durationMs: 500 });

// The example drawn on the Automations page in Figma.
const EXAMPLE: AutomationStep[] = [
  { id: 'p', kind: 'parallel', branches: [
    { id: 'b1', steps: [cue('a1'), wait('w1'), cue('a2'), wait('w2'), cue('a3')] },
    { id: 'b2', steps: [cue('m1')] },
    { id: 'b3', steps: [cue('c1'), cue('c2')] },
  ] },
  { id: 'd', kind: 'decision', paths: [
    { id: 'p1', when: { kind: 'before', time: '11:00' }, steps: [cue('d1')] },
    { id: 'p2', when: { kind: 'before', time: '17:00' }, steps: [cue('d2')] },
  ], otherwise: [cue('d3')] },
];

const at = (steps: AutomationStep[], key: string) => {
  const node = layoutFlow(steps).nodes.find((candidate) => candidate.key === key);
  if (!node) throw new Error(`No node ${key}`);
  return { x: node.x, y: node.y };
};

describe('layoutFlow', () => {
  it('offers one open + under the trigger when there are no steps', () => {
    const layout = layoutFlow([]);
    expect(layout.nodes.map((node) => node.key)).toEqual([TRIGGER_KEY]);
    expect(layout.slots).toMatchObject([{ list: { kind: 'root' }, index: 0, open: true }]);
  });

  it('places the example where the design has it', () => {
    expect(at(EXAMPLE, stepKey('p'))).toEqual({ x: 372, y: 76 });
    expect(at(EXAMPLE, stepKey('a1'))).toEqual({ x: 116, y: 140 });
    expect(at(EXAMPLE, stepKey('w2'))).toEqual({ x: 116, y: 336 });
    expect(at(EXAMPLE, stepKey('c2'))).toEqual({ x: 628, y: 236 });
    expect(at(EXAMPLE, joinKey('p'))).toEqual({ x: 372, y: 476 });
    expect(at(EXAMPLE, stepKey('d'))).toEqual({ x: 372, y: 520 });
    expect(at(EXAMPLE, pathKey('d', OTHERWISE))).toEqual({ x: 628, y: 616 });
    expect(at(EXAMPLE, stepKey('d2'))).toEqual({ x: 372, y: 660 });
  });

  it('keeps every path of the last decision open', () => {
    const open = layoutFlow(EXAMPLE).slots.filter((slot) => slot.open);
    expect(open.map((slot) => [slot.list.kind === 'path' ? slot.list.pathId : slot.list.kind, slot.index])).toEqual([['p1', 1], ['p2', 1], [OTHERWISE, 1]]);
  });

  it('brings the paths back together when steps follow a decision', () => {
    const steps = [...EXAMPLE, cue('after')];
    const layout = layoutFlow(steps);
    const incoming = layout.lines.filter((line) => line.to === stepKey('after'));
    expect(incoming.map((line) => line.via)).toEqual([pathKey('d', 'p1'), pathKey('d', 'p2'), pathKey('d', OTHERWISE)]);
    expect(layout.slots.filter((slot) => slot.open)).toMatchObject([{ list: { kind: 'root' }, index: 3 }]);
  });

  it('offers a place to add before, between and after every step, each once', () => {
    for (const steps of [EXAMPLE, [...EXAMPLE, cue('after')], [{ id: 'outer', kind: 'parallel', branches: [{ id: 'x', steps: [] }, { id: 'y', steps: EXAMPLE }] }] satisfies AutomationStep[]]) {
      const keys = layoutFlow(steps).slots.map((slot) => slot.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
    const inFirstBranch = layoutFlow(EXAMPLE).slots.filter((slot) => slot.list.kind === 'branch' && slot.list.branchId === 'b1').map((slot) => slot.index);
    expect(inFirstBranch.sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('never overlaps cards, however deep the steps are nested', () => {
    const nested: AutomationStep[] = [
      { id: 'outer', kind: 'parallel', branches: [{ id: 'x', steps: EXAMPLE }, { id: 'y', steps: [cue('y1')] }] },
      cue('last'),
    ];
    const layout = layoutFlow(nested);
    const cards = layout.nodes.filter((node) => node.kind === 'cue' || node.kind === 'decision');
    for (const [index, a] of cards.entries()) {
      for (const b of cards.slice(index + 1)) {
        const apart = Math.abs(a.x - b.x) >= 232 || Math.abs(a.y - b.y) >= FLOW_CARD_HEIGHT;
        expect(apart, `${a.key} and ${b.key}`).toBe(true);
      }
    }
    expect(layout.height).toBeGreaterThanOrEqual(Math.max(...cards.map((card) => card.y + FLOW_CARD_HEIGHT)));
  });
});

describe('linePath', () => {
  it('rounds corners and leaves straight lines straight', () => {
    expect(linePath({ points: [{ x: 10, y: 0 }, { x: 10, y: 20 }] })).toBe('M 10 0 L 10 20');
    expect(linePath({ points: [{ x: 0, y: 0 }, { x: 0, y: 20 }, { x: 50, y: 20 }, { x: 50, y: 40 }] })).toBe('M 0 0 L 0 12 Q 0 20 8 20 L 42 20 Q 50 20 50 28 L 50 40');
  });
});

describe('flowMarks', () => {
  const run = (events: object[]): AutomationRunView | null => [{ type: 'started', automationId: 'a', at: 0 }, ...events]
    .reduce<AutomationRunView | null>((view, event) => reduceRunView(view, { ...event, runId: 'r' } as AutomationProgressEvent), null);

  it('leaves everything idle without a run', () => {
    expect(flowMarks(EXAMPLE, null).size).toBe(0);
  });

  it('lights the chosen path and skips the others', () => {
    const marks = flowMarks(EXAMPLE, run([
      { type: 'step', stepId: 'p', status: 'running' }, { type: 'step', stepId: 'p', status: 'done' },
      { type: 'step', stepId: 'd', status: 'running' }, { type: 'path', stepId: 'd', pathId: 'p1' },
      { type: 'step', stepId: 'd1', status: 'done' },
    ]));
    expect(marks.get(stepKey('d'))).toBe('done');
    expect(marks.get(pathKey('d', 'p1'))).toBe('done');
    expect(marks.get(stepKey('d1'))).toBe('done');
    expect(marks.get(pathKey('d', OTHERWISE))).toBe('skipped');
    expect(marks.get(stepKey('d3'))).toBe('skipped');
    const layout = layoutFlow(EXAMPLE);
    const lit = layout.lines.filter((line) => isLineTravelled(line, marks)).map((line) => line.to);
    expect(lit).toContain(stepKey('d1'));
    expect(lit).not.toContain(pathKey('d', 'p2'));
  });

  it('does not reach the join until every branch has finished', () => {
    const marks = flowMarks(EXAMPLE, run([{ type: 'step', stepId: 'p', status: 'running' }, { type: 'step', stepId: 'm1', status: 'done' }]));
    expect(marks.get(joinKey('p'))).toBe('idle');
  });

  it('marks what was still going when the run was cancelled', () => {
    const marks = flowMarks(EXAMPLE, run([{ type: 'step', stepId: 'w1', status: 'running', endsAt: 10 }, { type: 'ended', outcome: 'cancelled', at: 5 }]));
    expect(marks.get(stepKey('w1'))).toBe('stopped');
  });
});
