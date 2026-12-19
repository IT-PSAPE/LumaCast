// Pointer gestures for the lyric track: drag-to-move, edge-drag-to-trim and
// marquee selection over empty space, with snapping (and its guide line)
// against cue boundaries and the playhead. Keyboard and focus handling stay
// in `LyricTrack`; this owns everything that begins with a pointer press.
import { useRef, useState } from 'react';
import type { MutableRefObject, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { cueEndMs, quantizeToFrame, snapTimeMs } from '../../../shared/cue-model';
import type { ChordCue, FrameRate } from '../../../shared/project';
import type { SelectMode, TimelineView } from '../../store/types';
import { useChordStore } from '../../store';
import { pxToMs, snapCandidates } from './timeline-math';
import { reportTrimClamp, trimClampReason } from './trim-feedback';

const SNAP_TOLERANCE_PX = 8;
const MARQUEE_THRESHOLD_PX = 3;

function selectModeFromEvent(event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): SelectMode {
  if (event.shiftKey) return 'add';
  if (event.metaKey || event.ctrlKey) return 'toggle';
  return 'replace';
}

type DragState =
  | { kind: 'move'; pointerId: number; ids: string[]; anchorStartMs: number; pointerStartMs: number; lastDeltaMs: number }
  | { kind: 'trim'; pointerId: number; id: string; edge: 'start' | 'end'; clampReported: boolean }
  | { kind: 'marquee'; pointerId: number; startClientX: number; startMs: number; moved: boolean };

export interface LyricTrackGestureInput {
  contentRef: RefObject<HTMLDivElement | null>;
  clipRefs: RefObject<Map<string, HTMLDivElement>>;
  /** Set while a pointer press owns focus, so the focus handler does not scroll the cue into view. */
  pointerFocus: MutableRefObject<boolean>;
  cancelEditFocus: () => void;
  cues: readonly ChordCue[];
  selection: readonly string[];
  view: TimelineView;
  fps: FrameRate;
  endOfTimelineMs: number;
}

export function useLyricTrackGestures(input: LyricTrackGestureInput) {
  const { contentRef, clipRefs, pointerFocus, cancelEditFocus, cues, selection, view, fps, endOfTimelineMs } = input;
  const select = useChordStore((state) => state.select);
  const selectFromInteraction = useChordStore((state) => state.selectFromInteraction);
  const clearSelection = useChordStore((state) => state.clearSelection);
  const seek = useChordStore((state) => state.seek);
  const moveCues = useChordStore((state) => state.moveCues);
  const trimCue = useChordStore((state) => state.trimCue);

  const dragRef = useRef<DragState | null>(null);
  const [marqueeRange, setMarqueeRange] = useState<{ startMs: number; endMs: number } | null>(null);
  const [snapGuideMs, setSnapGuideMs] = useState<number | null>(null);

  function msAtClientX(clientX: number): number {
    const bounds = contentRef.current?.getBoundingClientRect();
    const offsetX = bounds ? clientX - bounds.left : 0;
    return view.scrollMs + pxToMs(offsetX, view.zoom);
  }

  function toleranceMs(): number {
    return pxToMs(SNAP_TOLERANCE_PX, view.zoom);
  }

  function onClipPointerDown(event: ReactPointerEvent<HTMLDivElement>, cue: ChordCue) {
    event.stopPropagation();
    cancelEditFocus();
    pointerFocus.current = true;
    event.currentTarget.focus({ preventScroll: true });
    const alreadySelected = selection.includes(cue.id);
    const hasModifier = event.shiftKey || event.metaKey || event.ctrlKey;

    // A drag always carries the resulting selection: the clicked cue plus
    // whatever else was already selected, so dragging one clip in a
    // multi-selection moves the whole group.
    const ids = !hasModifier && alreadySelected
      ? selection.filter((id) => cues.some((entry) => entry.id === id))
      : selectFromInteraction(cues.map((entry) => entry.id), cue.id, {
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
      });
    // A modifier-click that removes this cue changes selection only; dragging
    // the now-deselected cue must not move it or the remaining selection.
    const dragIds = ids.includes(cue.id) ? ids : [];

    event.currentTarget.setPointerCapture(event.pointerId);
    // One undo step per drag, however many pointer moves it takes.
    if (dragIds.length > 0) {
      useChordStore.getState().beginTransaction(dragIds.length > 1 ? `Move ${dragIds.length} cues` : 'Move cue');
    }
    dragRef.current = {
      kind: 'move',
      pointerId: event.pointerId,
      ids: dragIds,
      anchorStartMs: cue.startMs,
      pointerStartMs: msAtClientX(event.clientX),
      lastDeltaMs: 0,
    };
  }

  function onHandlePointerDown(event: ReactPointerEvent<HTMLDivElement>, cue: ChordCue, edge: 'start' | 'end') {
    event.stopPropagation();
    cancelEditFocus();
    pointerFocus.current = true;
    clipRefs.current?.get(cue.id)?.focus({ preventScroll: true });
    selectFromInteraction(cues.map((entry) => entry.id), cue.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    useChordStore.getState().beginTransaction('Trim cue');
    dragRef.current = { kind: 'trim', pointerId: event.pointerId, id: cue.id, edge, clampReported: false };
  }

  function onTrackPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      kind: 'marquee',
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startMs: msAtClientX(event.clientX),
      moved: false,
    };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    if (drag.kind === 'move') {
      if (drag.ids.length === 0) return;
      const currentMs = msAtClientX(event.clientX);
      const rawCandidate = drag.anchorStartMs + (currentMs - drag.pointerStartMs);
      let candidate = rawCandidate;
      let snappedTo: number | null = null;
      if (!event.altKey) {
        const playheadMs = useChordStore.getState().playback.timeMs;
        const snapped = snapTimeMs(rawCandidate, snapCandidates(cues, playheadMs, drag.ids), toleranceMs());
        if (snapped !== rawCandidate) snappedTo = snapped;
        candidate = snapped;
      }
      candidate = quantizeToFrame(candidate, fps);
      const deltaMs = candidate - drag.anchorStartMs;
      const incrementalMs = deltaMs - drag.lastDeltaMs;
      if (incrementalMs !== 0) {
        moveCues(drag.ids, incrementalMs);
        drag.lastDeltaMs = deltaMs;
      }
      setSnapGuideMs(snappedTo);
      return;
    }

    if (drag.kind === 'trim') {
      const rawCandidate = msAtClientX(event.clientX);
      let candidate = rawCandidate;
      let snappedTo: number | null = null;
      if (!event.altKey) {
        const playheadMs = useChordStore.getState().playback.timeMs;
        const snapped = snapTimeMs(rawCandidate, snapCandidates(cues, playheadMs, [drag.id]), toleranceMs());
        if (snapped !== rawCandidate) snappedTo = snapped;
        candidate = snapped;
      }
      const target = Math.max(0, candidate);
      // Say so once per clamp, not on every pointer move while pressed against it.
      const reason = trimClampReason(useChordStore.getState().document.project.cues, drag.id, drag.edge, target, fps);
      if (reason && !drag.clampReported) reportTrimClamp(reason);
      drag.clampReported = reason !== null;
      trimCue(drag.id, drag.edge, target);
      setSnapGuideMs(snappedTo);
      return;
    }

    const currentMs = msAtClientX(event.clientX);
    const moved = drag.moved || Math.abs(event.clientX - drag.startClientX) > MARQUEE_THRESHOLD_PX;
    dragRef.current = { ...drag, moved };
    setMarqueeRange({ startMs: Math.min(drag.startMs, currentMs), endMs: Math.max(drag.startMs, currentMs) });
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (drag.kind === 'marquee') {
      if (!drag.moved) {
        clearSelection();
        seek(Math.max(0, drag.startMs));
      } else {
        const range = marqueeRange ?? { startMs: drag.startMs, endMs: drag.startMs };
        const ids = cues
          .filter((cue, index) => cue.startMs < range.endMs && cueEndMs(cues, index, endOfTimelineMs) > range.startMs)
          .map((cue) => cue.id);
        select(ids, selectModeFromEvent(event));
      }
    }

    if ((drag.kind === 'move' && drag.ids.length > 0) || drag.kind === 'trim') {
      useChordStore.getState().endTransaction();
    }

    dragRef.current = null;
    pointerFocus.current = false;
    setMarqueeRange(null);
    setSnapGuideMs(null);
  }

  return { marqueeRange, snapGuideMs, onClipPointerDown, onHandlePointerDown, onTrackPointerDown, onPointerMove, onPointerUp };
}
