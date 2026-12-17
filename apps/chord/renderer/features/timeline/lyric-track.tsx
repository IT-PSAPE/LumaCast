// The lyric track row: one absolutely-positioned clip per cue, with
// click/shift/cmd selection, double-click to inspect, drag-to-move,
// edge-drag-to-trim, marquee selection over empty space, and snapping (with
// a visible guide line) against cue boundaries and the playhead.
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { LinkBreak } from '@phosphor-icons/react';
import { cn } from '@lumacast/ui';
import { activeCueIndexAt, cueEndMs } from '../../../shared/cue-model';
import type { ChordCue } from '../../../shared/project';
import { useChordStore } from '../../store';
import { timelineEndMs } from '../../utils/timeline-end';
import { formatClock } from '../../utils/format-time';
import { msToPx, pxToMs } from './timeline-math';
import { useLyricTrackGestures } from './use-lyric-track-gestures';
import { TimelineLiveRegion } from './timeline-live-region';

export const LYRIC_TRACK_HEIGHT_PX = 56;

const KEYBOARD_HINT_ID = 'lyric-track-keyboard-hint';
const KEYBOARD_HINT = 'Enter shows the cue in the inspector. F2 edits its text. Alt+Left or Right moves the selected cue one frame. Alt+Shift+Left or Right trims its end. Ctrl+Alt+Left or Right trims its start.';
const EDGE_HANDLE_WIDTH_PX = 6;
const MIN_CLIP_WIDTH_PX = 4;

export const LyricTrack = memo(function LyricTrack() {
  const cues = useChordStore((state) => state.document.project.cues);
  const project = useChordStore((state) => state.document.project);
  const selection = useChordStore((state) => state.selection);
  const view = useChordStore((state) => state.timeline);
  const tool = useChordStore((state) => state.tool);
  const tapIndex = useChordStore((state) => state.tapIndex);
  const tapOrder = useChordStore((state) => state.tapOrder);
  const selectFromInteraction = useChordStore((state) => state.selectFromInteraction);
  const setInspectorTab = useChordStore((state) => state.setInspectorTab);
  const setTimelineView = useChordStore((state) => state.setTimelineView);

  const fps = project.composition.fps;
  const endOfTimelineMs = timelineEndMs(project);

  const contentRef = useRef<HTMLDivElement | null>(null);
  const clipRefs = useRef(new Map<string, HTMLDivElement>());
  const lastFocusedClip = useRef<HTMLDivElement | null>(null);
  const ownsFocus = useRef(false);
  const pointerFocus = useRef(false);
  const focusIntent = useRef(0);
  const [focusedCueId, setFocusedCueId] = useState<string | null>(null);
  const [editFocus, setEditFocus] = useState<{ id: string; session: number; intent: number } | null>(null);

  const activeIndex = useChordStore((state) => activeCueIndexAt(
    state.document.project.cues,
    state.playback.timeMs,
    timelineEndMs(state.document.project),
  ));
  const cueIds = useMemo(() => cues.map((cue) => cue.id), [cues]);
  const cueIdSet = useMemo(() => new Set(cueIds), [cueIds]);
  const tabStopId = focusedCueId && cueIdSet.has(focusedCueId)
    ? focusedCueId
    : [...selection].reverse().find((id) => cueIdSet.has(id)) ?? cueIds[0] ?? null;

  function cancelEditFocus() {
    focusIntent.current += 1;
    setEditFocus(null);
  }

  const gestures = useLyricTrackGestures({
    contentRef, clipRefs, pointerFocus, cancelEditFocus, cues, selection, view, fps, endOfTimelineMs,
  });

  function revealCue(cue: ChordCue) {
    const viewportPx = contentRef.current?.getBoundingClientRect().width || view.viewportWidth;
    if (viewportPx <= 0 || view.zoom <= 0) return;
    const index = cues.findIndex((entry) => entry.id === cue.id);
    const clipWidth = clipRefs.current.get(cue.id)?.getBoundingClientRect().width
      || Math.max(MIN_CLIP_WIDTH_PX, msToPx(cueEndMs(cues, index, endOfTimelineMs) - cue.startMs, view.zoom));
    const visibleMs = pxToMs(viewportPx, view.zoom);
    // Include actual padding/borders: a sub-frame cue can render wider than
    // its declared minimum, and its whole focus mark must remain visible.
    const visualEndMs = cue.startMs + pxToMs(clipWidth, view.zoom);
    let scrollMs = view.scrollMs;
    if (clipWidth >= viewportPx || cue.startMs < scrollMs) scrollMs = cue.startMs;
    else if (visualEndMs > scrollMs + visibleMs) scrollMs = visualEndMs - visibleMs;
    setTimelineView({ scrollMs: Math.max(0, scrollMs) });
  }

  function focusCue(id: string) {
    cancelEditFocus();
    pointerFocus.current = false;
    const clip = clipRefs.current.get(id);
    const alreadyFocused = clip === document.activeElement;
    clip?.focus({ preventScroll: true });
    // Home/End and boundary arrows may target the same node after a pan;
    // no focus event fires in that case, but it still needs revealing.
    if (alreadyFocused) {
      const cue = cues.find((entry) => entry.id === id);
      if (cue) revealCue(cue);
    }
  }

  // The focus-restore effect below reads the latest `focusCue` (it closes over
  // render state) without re-running whenever that closure changes identity.
  const focusCueRef = useRef(focusCue);
  useLayoutEffect(() => {
    focusCueRef.current = focusCue;
  });

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    // View movement belongs to timeline.scrollMs, never the hidden element's
    // native scroll position (including scrolling caused by native Tab focus).
    content.scrollLeft = 0;
    if (editFocus) {
      const state = useChordStore.getState();
      const target = document.querySelector<HTMLElement>('[data-ui-focus="cue-text"]');
      if (editFocus.intent === focusIntent.current
        && editFocus.session === state.getDocumentSession()
        && state.selection.length === 1 && state.selection[0] === editFocus.id
        && ownsFocus.current && content.contains(document.activeElement)
        && target?.dataset.cueId === editFocus.id) {
        target.querySelector<HTMLTextAreaElement>('textarea')?.focus();
      }
      setEditFocus(null);
      return;
    }
    // Removing/importing cues can remove the focused DOM node without a blur.
    // Restore only focus this track owned; never steal it from an editor.
    const lostClip = lastFocusedClip.current && !lastFocusedClip.current.isConnected;
    if (ownsFocus.current && ((document.activeElement === content && tabStopId)
      || (lostClip && document.activeElement === document.body))) {
      if (tabStopId) focusCueRef.current(tabStopId);
      else if (document.activeElement !== content) content.focus({ preventScroll: true });
    }
  }, [cues, selection, view, tabStopId, editFocus]);

  function handleClipKeyDown(event: ReactKeyboardEvent<HTMLDivElement>, cue: ChordCue) {
    const index = cueIds.indexOf(cue.id);
    let nextIndex: number;
    switch (event.key) {
      // Alt-modified arrows edit the cue (see ./keyboard-edit.ts); they bubble
      // to the timeline's shortcut handler instead of moving focus.
      case 'ArrowLeft': if (event.altKey) return; nextIndex = Math.max(0, index - 1); break;
      case 'ArrowRight': if (event.altKey) return; nextIndex = Math.min(cues.length - 1, index + 1); break;
      case 'Home': nextIndex = 0; break;
      case 'End': nextIndex = cues.length - 1; break;
      case ' ':
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        cancelEditFocus();
        selectFromInteraction(cueIds, cue.id, { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey });
        return;
      // Enter selects the cue and shows it in the inspector, but focus stays on
      // the clip so Alt+Arrow editing and arrow navigation continue. F2 is the
      // explicit "edit text" gesture; Escape in the text field returns here.
      case 'Enter':
      case 'F2': {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const intent = ++focusIntent.current;
        selectFromInteraction(cueIds, cue.id);
        setInspectorTab('cue');
        if (event.key === 'F2') setEditFocus({ id: cue.id, session: useChordStore.getState().getDocumentSession(), intent });
        return;
      }
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    const nextId = cueIds[nextIndex];
    if (nextId) focusCue(nextId);
  }

  function handleClipDoubleClick(cue: ChordCue) {
    selectFromInteraction(cues.map((entry) => entry.id), cue.id);
    setInspectorTab('cue');
  }

  return (
    <div className="flex border-b border-secondary" style={{ height: LYRIC_TRACK_HEIGHT_PX }} data-ui-region="lyric-track">
      <div className="flex w-32 shrink-0 flex-col justify-center gap-0.5 border-r border-secondary bg-primary px-2">
        <span className="text-label-sm text-secondary" title={KEYBOARD_HINT}>Lyrics</span>
        <TimelineLiveRegion />
        <span id={KEYBOARD_HINT_ID} className="sr-only">{KEYBOARD_HINT}</span>
      </div>
      <div
        ref={contentRef}
        className="relative flex-1 overflow-hidden bg-secondary"
        role="listbox"
        aria-label="Lyric cues"
        aria-orientation="horizontal"
        aria-multiselectable="true"
        aria-describedby={KEYBOARD_HINT_ID}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Control+Alt+ArrowLeft Control+Alt+ArrowRight"
        tabIndex={cues.length === 0 ? 0 : -1}
        onFocusCapture={() => { ownsFocus.current = true; }}
        onBlurCapture={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          ownsFocus.current = false;
          pointerFocus.current = false;
          cancelEditFocus();
        }}
        onScroll={(event) => { if (event.currentTarget.scrollLeft !== 0) event.currentTarget.scrollLeft = 0; }}
        onPointerDown={gestures.onTrackPointerDown}
        onPointerMove={gestures.onPointerMove}
        onPointerUp={gestures.onPointerUp}
        onPointerCancel={gestures.onPointerUp}
      >
        {cues.length === 0 ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-body-sm text-tertiary">
            Drop a lyric file, or add a cue
          </div>
        ) : null}
        {cues.map((cue, index) => {
          const endMs = cueEndMs(cues, index, endOfTimelineMs);
          const left = msToPx(cue.startMs - view.scrollMs, view.zoom);
          const width = Math.max(MIN_CLIP_WIDTH_PX, msToPx(endMs - cue.startMs, view.zoom));
          const selected = selection.includes(cue.id);
          const active = index === activeIndex;
          // `cues` is sorted by `startMs` (which tapping just re-times), so
          // the "next cue to tap" is looked up by id via `tapOrder`, not by
          // its live array position — see the field doc in `store/types.ts`.
          const tapTarget = tool === 'tap' && tapIndex !== null && tapOrder?.[tapIndex] === cue.id;
          return (
            <div
              key={cue.id}
              ref={(node) => { if (node) clipRefs.current.set(cue.id, node); else clipRefs.current.delete(cue.id); }}
              role="option"
              data-cue-id={cue.id}
              aria-selected={selected}
              aria-label={`Cue ${index + 1}, ${formatClock(cue.startMs)}: ${cue.text || 'Empty cue'}`}
              tabIndex={cue.id === tabStopId ? 0 : -1}
              className={cn(
                'absolute top-1 bottom-1 flex cursor-grab items-center overflow-hidden rounded-control border px-1.5 text-label-sm text-primary focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2',
                selected
                  ? 'border-brand bg-brand-soft-hover forced-colors:forced-color-adjust-none forced-colors:border-[Highlight] forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:ring-0 forced-colors:outline-[Highlight] forced-colors:focus-visible:outline-[HighlightText]!'
                  : 'border-secondary bg-tertiary',
                active ? 'ring-1 ring-brand' : null,
                tapTarget ? 'outline outline-2 outline-offset-1 outline-warning' : null,
              )}
              style={{ left, width }}
              onFocus={(event) => {
                cancelEditFocus();
                setFocusedCueId(cue.id);
                lastFocusedClip.current = event.currentTarget;
                if (!pointerFocus.current) revealCue(cue);
              }}
              onKeyDown={(event) => handleClipKeyDown(event, cue)}
              onPointerDown={(event) => gestures.onClipPointerDown(event, cue)}
              onDoubleClick={() => handleClipDoubleClick(cue)}
            >
              <span className="min-w-0 flex-1 truncate">{cue.text || 'Empty cue'}</span>
              {cue.override !== null ? (
                <LinkBreak className="ml-1 size-3 shrink-0 text-tertiary forced-colors:text-current" aria-label="Detached from theme" />
              ) : null}
              <div
                className="absolute left-0 top-0 h-full cursor-ew-resize"
                style={{ width: EDGE_HANDLE_WIDTH_PX }}
                onPointerDown={(event) => gestures.onHandlePointerDown(event, cue, 'start')}
              />
              <div
                className="absolute right-0 top-0 h-full cursor-ew-resize"
                style={{ width: EDGE_HANDLE_WIDTH_PX }}
                onPointerDown={(event) => gestures.onHandlePointerDown(event, cue, 'end')}
              />
            </div>
          );
        })}
        {gestures.marqueeRange ? (
          <div
            className="pointer-events-none absolute top-0 h-full border border-brand bg-brand-subtle"
            style={{
              left: msToPx(gestures.marqueeRange.startMs - view.scrollMs, view.zoom),
              width: msToPx(gestures.marqueeRange.endMs - gestures.marqueeRange.startMs, view.zoom),
            }}
          />
        ) : null}
        {gestures.snapGuideMs !== null ? (
          <div
            className="pointer-events-none absolute top-0 h-full w-px bg-warning"
            style={{ left: msToPx(gestures.snapGuideMs - view.scrollMs, view.zoom) }}
          />
        ) : null}
      </div>
    </div>
  );
});
