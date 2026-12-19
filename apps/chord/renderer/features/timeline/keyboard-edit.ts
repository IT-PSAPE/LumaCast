// Keyboard cue editing: the pointer drag's move / edge-trim, one frame per
// key press, for users who cannot drag. It reuses the store's own
// `moveCues` / `trimCue` (so frame quantising and neighbour clamping are the
// same as dragging) and adds snap-stop: a press that would pass a snap point
// (another cue's boundary, the playhead, zero) stops on it, so off-grid
// imported times are never skipped over. The next press continues past it.
//
//   Alt+Left/Right         move the selected cue(s) one frame
//   Alt+Shift+Left/Right   trim the selected cue's end one frame
//   Ctrl+Alt+Left/Right    trim the selected cue's start one frame
import { cueEndMs, frameDurationMs, trimCue as trimCuePure } from '../../../shared/cue-model';
import type { ChordCue } from '../../../shared/project';
import { useChordStore } from '../../store';
import { formatClock } from '../../utils/format-time';
import { timelineEndMs } from '../../utils/timeline-end';
import { announceTimeline } from './announcer';
import { reportTrimClamp, trimClampReason } from './trim-feedback';
import { snapCandidates } from './timeline-math';

export type KeyboardCueEdit = 'move' | 'trim-start' | 'trim-end';
export type Direction = -1 | 1;

/** Which edit an arrow key's modifiers ask for, or null when they ask for none (plain navigation). */
export function keyboardEditFor(event: { altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): KeyboardCueEdit | null {
  if (!event.altKey || event.metaKey) return null;
  if (event.ctrlKey) return event.shiftKey ? null : 'trim-start';
  return event.shiftKey ? 'trim-end' : 'move';
}

/**
 * One step from `from` toward `to`, stopping at the nearest candidate passed
 * on the way (landing on one counts). `snapped` is true when it stopped on one.
 */
export function snapStop(from: number, to: number, candidates: readonly number[]): { time: number; snapped: boolean } {
  const direction = Math.sign(to - from);
  if (direction === 0) return { time: to, snapped: false };
  let nearest: number | null = null;
  for (const candidate of candidates) {
    const passed = direction > 0 ? candidate > from && candidate <= to : candidate < from && candidate >= to;
    if (!passed) continue;
    if (nearest === null || Math.abs(candidate - from) < Math.abs(nearest - from)) nearest = candidate;
  }
  return nearest === null ? { time: to, snapped: false } : { time: nearest, snapped: true };
}

function cueNumber(cues: readonly ChordCue[], id: string): number {
  return cues.findIndex((cue) => cue.id === id) + 1;
}

function moveSelection(direction: Direction): void {
  const state = useChordStore.getState();
  const { cues, composition } = state.document.project;
  const ids = state.selection.filter((id) => cues.some((cue) => cue.id === id));
  if (ids.length === 0) {
    announceTimeline('No cue selected');
    return;
  }
  const frame = frameDurationMs(composition.fps);
  const candidates = snapCandidates(cues, state.playback.timeMs, ids);
  const horizon = timelineEndMs(state.document.project);

  // The group moves as far as its most constrained edge allows.
  let delta = direction * frame;
  let snapped = false;
  for (const id of ids) {
    const index = cues.findIndex((cue) => cue.id === id);
    const cue = cues[index]!;
    const edges = [cue.startMs, cueEndMs(cues, index, horizon)].filter(Number.isFinite);
    for (const edge of edges) {
      const stop = snapStop(edge, edge + delta, candidates);
      if (!stop.snapped) continue;
      snapped = true;
      // Tolerance: `edge + delta - edge` is not exactly `delta` in floating point.
      if (Math.abs(stop.time - edge) < Math.abs(delta) - 1e-6) delta = stop.time - edge;
    }
  }

  const first = cues.find((cue) => cue.id === ids[0]);
  const before = ids.map((id) => cues.find((cue) => cue.id === id)?.startMs);
  state.moveCues(ids, delta);
  const after = useChordStore.getState().document.project.cues;
  const moved = ids.some((id, i) => after.find((cue) => cue.id === id)?.startMs !== before[i]);
  if (!moved || !first) {
    announceTimeline(direction < 0 ? 'Cannot move earlier' : 'Cannot move later');
    return;
  }
  const newStart = after.find((cue) => cue.id === first.id)?.startMs ?? first.startMs;
  const subject = ids.length > 1 ? `${ids.length} cues` : `cue ${cueNumber(after, first.id)}`;
  announceTimeline(`Moved ${subject} to ${formatClock(newStart)}${snapped ? ', snapped' : ''}`);
}

function trimSelection(edge: 'start' | 'end', direction: Direction): void {
  const state = useChordStore.getState();
  const { cues, composition } = state.document.project;
  const ids = state.selection.filter((id) => cues.some((cue) => cue.id === id));
  if (ids.length === 0) {
    announceTimeline('No cue selected');
    return;
  }
  const frame = frameDurationMs(composition.fps);
  const horizon = timelineEndMs(state.document.project);
  state.beginTransaction(ids.length > 1 ? `Trim ${ids.length} cues` : 'Trim cue');
  let snapped = false;
  let changed = false;
  let refusal: string | null = null;
  try {
    for (const id of ids) {
      const current = useChordStore.getState().document.project.cues;
      const index = current.findIndex((cue) => cue.id === id);
      const cue = current[index];
      if (!cue) continue;
      const from = edge === 'start' ? cue.startMs : cueEndMs(current, index, horizon);
      if (!Number.isFinite(from)) continue;
      const stop = snapStop(from, from + direction * frame, snapCandidates(current, state.playback.timeMs, [id]));
      snapped ||= stop.snapped;
      // Only edit when the edge really moves: a neighbour or the cue itself
      // can clamp it, and a no-op must not leave an empty undo step.
      const trimmed = trimCuePure(current, id, edge, Math.max(0, stop.time), composition.fps);
      const edgeAfter = edge === 'start' ? trimmed[index]!.startMs : cueEndMs(trimmed, index, horizon);
      if (Math.abs(edgeAfter - from) < 1e-6) {
        refusal ??= trimClampReason(current, id, edge, Math.max(0, stop.time), composition.fps);
        continue;
      }
      changed = true;
      state.trimCue(id, edge, Math.max(0, stop.time));
    }
  } finally {
    state.endTransaction();
  }

  if (!changed) {
    if (refusal) reportTrimClamp(refusal);
    else announceTimeline(`Cannot trim the ${edge} ${direction < 0 ? 'earlier' : 'later'}`);
    return;
  }
  const after = useChordStore.getState().document.project.cues;
  const index = after.findIndex((cue) => cue.id === ids[0]);
  const cue = after[index];
  if (!cue) return;
  const now = edge === 'start' ? cue.startMs : cueEndMs(after, index, horizon);
  const subject = ids.length > 1 ? `${ids.length} cues` : `cue ${index + 1}`;
  announceTimeline(`Trimmed ${edge} of ${subject} to ${formatClock(now)}${snapped ? ', snapped' : ''}`);
}

/** Runs one keyboard edit against the current selection and announces the result. */
export function runKeyboardEdit(edit: KeyboardCueEdit, direction: Direction): void {
  if (edit === 'move') moveSelection(direction);
  else trimSelection(edit === 'trim-start' ? 'start' : 'end', direction);
}
