// Where every part of an automation's flow sits, from top to bottom (ADR-0149).
// Pure geometry over the step tree: the editor canvas and the thumbnails draw
// from the same result, so a thumbnail is always the automation's own shape.
import { OTHERWISE, ROOT_STEPS, type AutomationRunView, type AutomationStep, type StepListRef } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';

export const FLOW_CARD_WIDTH = 232;
export const FLOW_TRIGGER_WIDTH = 296;
export const FLOW_CARD_HEIGHT = 56;
export const FLOW_LABEL_HEIGHT = 24;
const LANE_GAP = 24;
/** Between two cards: room for the line, and for the + that appears on it. */
const CARD_GAP = 40;
/** On either side of a label. */
const LABEL_GAP = 20;

export const TRIGGER_KEY = 'trigger';
export const stepKey = (stepId: Id): string => `step:${stepId}`;
export const joinKey = (stepId: Id): string => `join:${stepId}`;
export const pathKey = (stepId: Id, pathId: Id): string => `path:${stepId}:${pathId}`;

/** `x` is the centre of the node and `y` its top. Labels size themselves around `x`. */
export interface FlowNode {
  key: string;
  kind: 'trigger' | 'cue' | 'wait' | 'parallel' | 'join' | 'decision' | 'path';
  /** Absent on the trigger only. */
  stepId?: Id;
  pathId?: Id;
  x: number;
  y: number;
}

export interface FlowPoint { x: number; y: number }

export interface FlowLine {
  key: string;
  points: FlowPoint[];
  /** The node this line leads to; the line counts as travelled once that node is reached. Null when it leads to a +. */
  to: string | null;
  /** The line also leaves the end of this decision path, so it is only travelled when that path was taken. */
  via?: string;
}

/** A place to add a step. `open` ones sit at the end of a flow and always show; the rest show on their line when pointed at. */
export interface FlowSlot {
  key: string;
  list: StepListRef;
  index: number;
  x: number;
  y: number;
  open: boolean;
}

export interface FlowLayout {
  width: number;
  height: number;
  nodes: FlowNode[];
  lines: FlowLine[];
  slots: FlowSlot[];
}

const lanesWidth = (widths: number[]): number => widths.reduce((sum, width) => sum + width, 0) + LANE_GAP * (widths.length - 1);

function listWidth(steps: readonly AutomationStep<object>[]): number {
  return Math.max(FLOW_CARD_WIDTH, ...steps.map((step) => {
    if (step.kind === 'parallel') return lanesWidth(step.branches.map((branch) => listWidth(branch.steps)));
    if (step.kind === 'decision') return lanesWidth([...step.paths.map((path) => listWidth(path.steps)), listWidth(step.otherwise)]);
    return FLOW_CARD_WIDTH;
  }));
}

const slotKey = (list: StepListRef, index: number): string => {
  const owner = list.kind === 'root' ? 'root' : list.kind === 'branch' ? `${list.stepId}:${list.branchId}` : `${list.stepId}:${list.pathId}`;
  return `slot:${owner}:${index}`;
};

/** What a line starts from: the ends that meet at the next node, and how far down they meet. */
interface Incoming {
  ends: { x: number; y: number; via?: string }[];
  /** Where the ends come together before going on to the next node. Absent for a straight line. */
  meetY?: number;
  /** Where the next node starts, when the incoming lines already decide it. */
  nextY?: number;
  afterCard: boolean;
}

export function layoutFlow<C extends object>(steps: readonly AutomationStep<C>[]): FlowLayout {
  const nodes: FlowNode[] = [];
  const lines: FlowLine[] = [];
  const slots: FlowSlot[] = [];
  const width = Math.max(FLOW_TRIGGER_WIDTH, listWidth(steps));
  let height = 0;

  const reach = (y: number): number => { height = Math.max(height, y); return y; };

  function connect(incoming: Incoming, x: number, y: number, to: string | null, key: string): void {
    for (const [index, end] of incoming.ends.entries()) {
      const points: FlowPoint[] = [{ x: end.x, y: end.y }];
      if (incoming.meetY !== undefined && end.x !== x) points.push({ x: end.x, y: incoming.meetY }, { x, y: incoming.meetY });
      points.push({ x, y });
      lines.push({ key: `${key}:${index}`, points, to, ...(end.via ? { via: end.via } : {}) });
    }
  }

  // Lays out one list down the centre line `x`. `tail` marks the end of the whole
  // flow, where there is nothing further down to join, so each end stays open.
  function placeList(list: readonly AutomationStep<C>[], ref: StepListRef, x: number, start: Incoming, tail: boolean): Incoming {
    let incoming = start;

    function nextY(isCard: boolean): number {
      if (incoming.nextY !== undefined) return incoming.nextY;
      return incoming.ends[0].y + (isCard && incoming.afterCard ? CARD_GAP : LABEL_GAP);
    }
    function addSlot(index: number, y: number): void {
      const from = incoming.meetY ?? incoming.ends[0].y;
      slots.push({ key: slotKey(ref, index), list: ref, index, x, y: (from + y) / 2, open: false });
    }

    for (const [index, step] of list.entries()) {
      const isCard = step.kind === 'cue' || step.kind === 'decision';
      const y = nextY(isCard);
      const key = stepKey(step.id);
      addSlot(index, y);
      connect(incoming, x, y, key, key);
      nodes.push({ key, kind: step.kind, stepId: step.id, x, y });
      const bottom = reach(y + (isCard ? FLOW_CARD_HEIGHT : FLOW_LABEL_HEIGHT));

      if (step.kind === 'cue' || step.kind === 'wait') {
        incoming = { ends: [{ x, y: bottom }], afterCard: isCard };
        continue;
      }

      const isLast = index === list.length - 1;
      const meetY = bottom + LABEL_GAP;
      const laneY = meetY + LABEL_GAP;

      if (step.kind === 'parallel') {
        const widths = step.branches.map((branch) => listWidth(branch.steps));
        let left = x - lanesWidth(widths) / 2;
        const ends: Incoming['ends'] = [];
        for (const [lane, branch] of step.branches.entries()) {
          const laneX = left + widths[lane] / 2;
          left += widths[lane] + LANE_GAP;
          const branchRef: StepListRef = { kind: 'branch', stepId: step.id, branchId: branch.id };
          const laneStart: Incoming = { ends: [{ x, y: bottom }], meetY, nextY: laneY, afterCard: false };
          if (branch.steps.length === 0) ends.push(placeEmpty(branchRef, laneX, laneStart, `${key}:${branch.id}`));
          else ends.push(...placeList(branch.steps, branchRef, laneX, laneStart, false).ends);
        }
        const joinMeetY = Math.max(...ends.map((end) => end.y)) + LABEL_GAP;
        const joinY = joinMeetY + LABEL_GAP;
        for (const [lane, branch] of step.branches.entries()) {
          if (branch.steps.length > 0) endSlot({ kind: 'branch', stepId: step.id, branchId: branch.id }, branch.steps.length, ends[lane]);
        }
        connect({ ends, meetY: joinMeetY, afterCard: false }, x, joinY, joinKey(step.id), joinKey(step.id));
        nodes.push({ key: joinKey(step.id), kind: 'join', stepId: step.id, x, y: joinY });
        incoming = { ends: [{ x, y: reach(joinY + FLOW_LABEL_HEIGHT) }], afterCard: false };
        continue;
      }

      const openEnds = tail && isLast;
      const paths = [...step.paths.map((path) => ({ id: path.id, steps: path.steps })), { id: OTHERWISE, steps: step.otherwise }];
      const widths = paths.map((path) => listWidth(path.steps));
      let left = x - lanesWidth(widths) / 2;
      const ends: Incoming['ends'] = [];
      for (const [lane, path] of paths.entries()) {
        const laneX = left + widths[lane] / 2;
        left += widths[lane] + LANE_GAP;
        const labelKey = pathKey(step.id, path.id);
        connect({ ends: [{ x, y: bottom }], meetY, afterCard: false }, laneX, laneY, labelKey, labelKey);
        nodes.push({ key: labelKey, kind: 'path', stepId: step.id, pathId: path.id, x: laneX, y: laneY });
        const pathRef: StepListRef = { kind: 'path', stepId: step.id, pathId: path.id };
        const pathStart: Incoming = { ends: [{ x: laneX, y: reach(laneY + FLOW_LABEL_HEIGHT) }], afterCard: false };
        const laneEnd = placeList(path.steps, pathRef, laneX, pathStart, openEnds);
        if (!openEnds) {
          for (const end of laneEnd.ends) ends.push({ ...end, via: labelKey });
          if (laneEnd.ends.length === 1) endSlot(pathRef, path.steps.length, laneEnd.ends[0]);
        }
      }
      if (openEnds) return { ends: [], afterCard: true };
      const rejoinY = Math.max(...ends.map((end) => end.y)) + LABEL_GAP;
      incoming = { ends, meetY: rejoinY, nextY: rejoinY + LABEL_GAP, afterCard: false };
      if (isLast) {
        // Nothing follows in this list, so bring the paths together here and go on as one line.
        connect(incoming, x, rejoinY + LABEL_GAP, null, `rejoin:${step.id}`);
        slots.push({ key: slotKey(ref, list.length), list: ref, index: list.length, x, y: rejoinY + LABEL_GAP / 2, open: false });
        incoming = { ends: [{ x, y: reach(rejoinY + LABEL_GAP) }], afterCard: false };
      }
    }

    if (tail) placeOpenEnd(ref, list.length, x, incoming);
    return incoming;
  }

  function placeOpenEnd(ref: StepListRef, index: number, x: number, incoming: Incoming): void {
    const y = incoming.ends[0].y + LABEL_GAP;
    connect(incoming, x, y, null, slotKey(ref, index));
    slots.push({ key: slotKey(ref, index), list: ref, index, x, y: reach(y + LABEL_GAP) - LABEL_GAP / 2, open: true });
  }

  // An empty branch is nothing but its +, so the + stands in for the steps.
  function placeEmpty(ref: StepListRef, x: number, incoming: Incoming, key: string): { x: number; y: number } {
    const y = incoming.nextY ?? incoming.ends[0].y;
    connect(incoming, x, y, null, key);
    slots.push({ key: slotKey(ref, 0), list: ref, index: 0, x, y: y + LABEL_GAP / 2, open: true });
    return { x, y: reach(y + LABEL_GAP) };
  }

  // After the last step of a lane, on the line that goes on to the join.
  function endSlot(ref: StepListRef, index: number, end: { x: number; y: number }): void {
    if (slots.some((slot) => slot.key === slotKey(ref, index))) return;
    slots.push({ key: slotKey(ref, index), list: ref, index, x: end.x, y: end.y + LABEL_GAP / 2, open: false });
  }

  nodes.push({ key: TRIGGER_KEY, kind: 'trigger', x: width / 2, y: 0 });
  placeList(steps, ROOT_STEPS, width / 2, { ends: [{ x: width / 2, y: reach(FLOW_CARD_HEIGHT) }], afterCard: true }, true);
  return { width, height, nodes, lines, slots };
}

/** SVG path data for a line, with its corners rounded. */
export function linePath({ points }: Pick<FlowLine, 'points'>, radius = 8): string {
  const [first, ...rest] = points;
  let d = `M ${first.x} ${first.y}`;
  for (const [index, point] of rest.entries()) {
    const before = points[index];
    const after = points[index + 2];
    if (!after) { d += ` L ${point.x} ${point.y}`; break; }
    const inLength = Math.abs(point.x - before.x) + Math.abs(point.y - before.y);
    const outLength = Math.abs(after.x - point.x) + Math.abs(after.y - point.y);
    const r = Math.min(radius, inLength / 2, outLength / 2);
    const towards = (target: FlowPoint): FlowPoint => ({ x: point.x + Math.sign(target.x - point.x) * r, y: point.y + Math.sign(target.y - point.y) * r });
    const enter = towards(before);
    const leave = towards(after);
    d += ` L ${enter.x} ${enter.y} Q ${point.x} ${point.y} ${leave.x} ${leave.y}`;
  }
  return d;
}

export type FlowMark = 'idle' | 'running' | 'done' | 'failed' | 'stopped' | 'skipped';

/** How each node looks for one run. Without a run every node is idle. */
export function flowMarks<C extends object>(steps: readonly AutomationStep<C>[], run: AutomationRunView | null): Map<string, FlowMark> {
  const marks = new Map<string, FlowMark>();
  if (!run) return marks;
  marks.set(TRIGGER_KEY, 'done');
  const view = run;

  function mark(list: readonly AutomationStep<C>[], skipped: boolean): void {
    for (const step of list) {
      const status: FlowMark = skipped ? 'skipped' : view.steps[step.id]?.status ?? 'idle';
      marks.set(stepKey(step.id), status);
      if (step.kind === 'parallel') {
        // The join is only reached once every branch has finished.
        marks.set(joinKey(step.id), status === 'done' || status === 'skipped' ? status : 'idle');
        for (const branch of step.branches) mark(branch.steps, skipped);
      }
      if (step.kind === 'decision') {
        const taken = view.paths[step.id];
        // The runtime finishes a decision with its path. The choice itself is made as soon as there is one.
        if (taken !== undefined && !skipped) marks.set(stepKey(step.id), 'done');
        for (const path of [...step.paths, { id: OTHERWISE, steps: step.otherwise }]) {
          const notTaken = skipped || (taken !== undefined && taken !== path.id);
          marks.set(pathKey(step.id, path.id), notTaken ? 'skipped' : taken === path.id ? 'done' : 'idle');
          mark(path.steps, notTaken);
        }
      }
    }
  }
  mark(steps, false);
  return marks;
}

/** Whether the run has travelled a line, so it is drawn lit. */
export function isLineTravelled(line: FlowLine, marks: ReadonlyMap<string, FlowMark>): boolean {
  if (line.to === null) return false;
  const reached = marks.get(line.to) ?? 'idle';
  if (reached === 'idle' || reached === 'skipped') return false;
  return line.via === undefined || marks.get(line.via) === 'done';
}
