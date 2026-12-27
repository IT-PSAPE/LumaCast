import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EyeSlash } from '@phosphor-icons/react';
import { EmptyState } from '@lumacast/ui';
import { isAudioFormat, type PictureSize } from '@lumacast/media-model';
import { PART_LIMIT, secondsOfEdit } from '../../shared/parts';
import type { StageProps } from '../stage-contract';
import { Framed } from './Framed';
import { Clock, useClock, useLatest, useSize } from './hooks';
import { Message } from './Message';
import { Timeline } from './Timeline';
import { TrimControls } from './TrimControls';
import { leastPart, movePart, nextEdge, partsEdit, partToSet, putBack, removePart, sectionAt, sectionsOf, shownParts, splitAt, typeEdge, unsplitAt, type Side } from './parts';
import { isTrimValid, type TrimEdge } from './trim';
import { usePlayer } from './usePlayer';
import { useStill } from './useStill';
import { clampView, showsTenths, viewHolding, type Span } from './view';

const unknownShape: PictureSize = { width: 1920, height: 1080 };
/** The very end of a file has no frame of its own. */
const lastFrameGap = 0.05;

/** Keys that belong to what has the focus. */
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement
    && (target.isContentEditable || Boolean(target.closest('input:not([type=range]):not([type=checkbox]), textarea, select, [role=dialog], [role=menu], [role=listbox]')));
}

/** A video or a sound: what it looks like, where it is cut, and playing it. */
export function MediaStage({ file, edit, choices, ratio, locked, onEdit, onRatioCleared }: StageProps) {
  const isVideo = file.kind === 'video';
  const duration = file.duration ?? 0;
  const saved = useMemo(() => shownParts(edit, duration), [edit, duration]);
  const [draft, setDraft] = useState<Span[] | null>(null);
  const parts = draft ?? saved;
  const [wantedView, setView] = useState<Span>({ start: 0, end: duration });
  const view = useMemo(() => clampView(wantedView, duration), [wantedView, duration]);
  const [clock] = useState(() => new Clock(saved[0]!.start));
  const [area, room] = useSize();
  const [natural, setNatural] = useState<PictureSize>();

  const player = usePlayer(file, clock, parts, edit, locked);
  const still = useStill(file.id, Math.max(room.width, room.height), Math.min(clock.time, Math.max(0, duration - lastFrameGap)), isVideo && !player.playable);
  const { show: play, toggle } = player;
  const { show: showStill } = still;
  const [side, setSide] = useState<Side>('after');
  const seek = useCallback((time: number, meant: Side = 'after') => {
    setSide(meant);
    play(time);
    showStill(Math.min(time, Math.max(0, duration - lastFrameGap)));
  }, [play, showStill, duration]);

  const least = leastPart(file.framesPerSecond);
  const several = parts.length > 1;
  const wrong = parts.findIndex((part) => !isTrimValid(part));
  const valid = wrong < 0;
  const sections = useMemo(() => sectionsOf(parts, duration), [parts, duration]);
  const under = useClock(clock, (time) => sectionAt(sections, time, side));
  // A time field keeps to its part while someone types, even when playing goes on to the next.
  const [typing, setTyping] = useState<number | null>(null);
  // Times the wrong way round come first, wherever the playhead is.
  const current = valid ? sections.find(({ kept, index }) => kept && index === typing) ?? sections[under]! : { ...parts[wrong]!, kept: true, index: wrong };
  const canStart = useClock(clock, (time) => partToSet(parts, 'start', time) === null ? 0 : 1) === 1;
  const canEnd = useClock(clock, (time) => partToSet(parts, 'end', time) === null ? 0 : 1) === 1;
  const atSplit = useClock(clock, (time) => valid && unsplitAt(parts, time) ? 1 : 0) === 1;
  const canSplit = useClock(clock, (time) => valid && splitAt(parts, time, least) ? 1 : 0) === 1;
  const playhead = useRef<HTMLDivElement | null>(null);

  const change = (next: readonly Span[]) => onEdit(partsEdit(next, duration));
  const pick = (time: number, edge: TrimEdge) => seek(time, edge === 'start' ? 'after' : 'before');
  const changeTrim = (next: Span[], index: number, edge: TrimEdge, done: boolean) => {
    pick(next[index]![edge], edge);
    setDraft(done ? null : next);
    if (done) change(next);
  };
  const setEdge = (next: Span[], index: number, edge: TrimEdge) => {
    setView(viewHolding(view, next[index]![edge], duration));
    if (several) pick(next[index]![edge], edge);
    change(next);
  };
  const setFromPlayhead = (edge: TrimEdge) => {
    const index = valid ? partToSet(parts, edge, clock.time) : wrong;
    if (index === null) return;
    // The part stays the one that is meant, with the playhead at its end.
    setSide(edge === 'start' ? 'after' : 'before');
    setEdge(several ? movePart(parts, index, edge, clock.time, duration, least) : typeEdge(parts, 0, edge, clock.time, duration), index, edge);
  };
  const playOrPause = () => {
    // Playing ends at the end of the last part, not at the start of what comes after it.
    setSide('before');
    toggle();
  };
  // Each of these stops playing, so that what was meant does not run away from the playhead.
  const split = (next: readonly Span[] | null) => {
    if (!next) return;
    // Someone who split at both ends of something means what lies between them.
    seek(clock.time, 'before');
    change(next);
  };
  const removeOrPutBack = () => {
    const next = current.kept ? removePart(parts, current.index) : putBack(parts, current);
    if (!next) return;
    seek(clock.time, side);
    change(next);
  };
  const jump = (direction: 1 | -1) => {
    const edge = nextEdge(parts, clock.time, direction);
    if (edge === null) return;
    setView(viewHolding(view, edge, duration));
    seek(edge);
  };

  const keys = useLatest((event: KeyboardEvent) => {
    if (locked || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
    const key = event.key.toLowerCase();
    if (key === ' ') {
      // Space on a button or a tick presses it. The crop and the open file have nothing to press, so there it plays.
      if (event.target instanceof HTMLElement && event.target.closest('button:not([aria-label^="Crop,"], [aria-current=true]), input, a, [role=checkbox], [role=button]') && !event.target.matches('input[type=range]')) return;
      event.preventDefault();
      if (!event.repeat) playOrPause();
    } else if (key === 'i') setFromPlayhead('start');
    else if (key === 'o') setFromPlayhead('end');
    else if (isVideo && !event.repeat && (key === 's' || key === 'delete' || key === 'backspace')) {
      if (key === 's') split(canSplit ? splitAt(parts, clock.time, least) : null);
      else if (current.kept) removeOrPutBack();
      // In the row of files, Delete would remove the whole video next. A handle would be that of another part once its own is gone.
      playhead.current?.focus({ preventScroll: true });
    }
  });
  useEffect(() => {
    const press = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [keys]);

  // An export may start while a handle is held.
  const wasLocked = useRef(locked);
  useEffect(() => {
    if (locked && !wasLocked.current) setDraft(null);
    wasLocked.current = locked;
  }, [locked]);

  const size = file.width && file.height ? { width: file.width, height: file.height } : natural ?? unknownShape;
  const extension = file.extension.toUpperCase();
  const off = choices.kind === 'video' && isAudioFormat(choices.format);
  const trim = several ? current : parts[0]!;
  const noPicture = isVideo && !player.playable && still.source === null;

  const timeline = <Timeline id={file.id} duration={duration} framesPerSecond={file.framesPerSecond} look={isVideo ? 'video' : 'sound'} ratio={size.width / size.height} hasSound={!isVideo || file.hasAudio !== false}
    blank={noPicture} clock={clock} parts={parts} current={current} least={least} view={view} locked={locked} playhead={playhead}
    onTrim={changeTrim} onCancel={() => setDraft(null)} onPick={(index, edge) => pick(parts[index]![edge], edge)} onJump={jump} onSeek={seek} onView={setView}
    className={isVideo ? 'h-27 shrink-0' : player.playable ? 'h-[70%] max-h-80' : 'h-[55%] max-h-48'} />;

  return <div className="flex min-h-0 flex-1 flex-col gap-3 pb-5 max-[1099px]:pb-4">
    <div ref={area} className="flex min-h-0 flex-1 flex-col">
      {!isVideo ? <div className="flex min-h-0 flex-1 flex-col justify-center gap-3">
        {/* The player for a sound has nothing to show. */}
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        {player.playable ? <audio ref={player.attach} preload="auto" hidden /> : null}
        {timeline}
        {player.playable ? null : <p className="shrink-0 text-center text-body-md text-tertiary">Recast can’t play {extension}, but it can still be converted</p>}
      </div> : noPicture ? <Message icon={<EyeSlash weight="regular" />} title="No preview for this video">
        <EmptyState.Description>It can still be converted. Times can be typed below.</EmptyState.Description>
      </Message> : <Framed source={size} edit={edit} ratio={ratio} locked={locked} off={off} onEdit={onEdit} onRatioCleared={onRatioCleared}
        note={!player.playable && !off && still.source ? `Recast can’t play ${extension}, so this picture stays still` : undefined}>
        {() => player.playable
          // The file is the person's own, and its captions are not Recast's to add.
          // eslint-disable-next-line jsx-a11y/media-has-caption
          ? <video ref={player.attach} preload="auto" playsInline disablePictureInPicture className="size-full"
            onLoadedMetadata={(event) => setNatural({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })} />
          : still.source ? <img alt={file.name} src={still.source} draggable={false} className="size-full object-contain" /> : null}
      </Framed>}
    </div>
    {isVideo ? timeline : null}
    <TrimControls clock={clock} trim={trim} length={secondsOfEdit({ ...partsEdit(parts, duration), speed: edit.speed }, duration)} duration={duration} tenths={showsTenths(view)}
      playing={player.playing} playable={player.playable} locked={locked} fieldsOff={several && !current.kept} canStart={canStart || !valid} canEnd={canEnd || !valid} onToggle={playOrPause} onSet={setFromPlayhead}
      onEdge={(edge, time) => setEdge(typeEdge(parts, several ? current.index : 0, edge, time, duration), several ? current.index : 0, edge)} onLeave={() => setTyping(null)}
      onReveal={(edge) => { setTyping(several ? current.index : null); setView(viewHolding(view, trim[edge], duration)); }}
      parts={isVideo ? {
        count: parts.length, place: !current.kept ? 'Left out' : several ? `Part ${current.index + 1} of ${parts.length}` : '',
        atSplit, canSplit, inGap: !current.kept, canRemove: current.kept ? several : parts.length < PART_LIMIT, separate: edit.separate === true,
        onSplit: () => split(atSplit ? unsplitAt(parts, clock.time) : splitAt(parts, clock.time, least)), onRemove: removeOrPutBack, onSeparate: (separate) => onEdit({ separate }),
      } : undefined} />
  </div>;
}
