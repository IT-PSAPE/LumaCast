import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EyeSlash } from '@phosphor-icons/react';
import { EmptyState } from '@lumacast/ui';
import { isAudioFormat, type PictureSize } from '@lumacast/media-model';
import type { StageProps } from '../stage-contract';
import { Framed } from './Framed';
import { Clock, useLatest, useSize } from './hooks';
import { Message } from './Message';
import { Timeline } from './Timeline';
import { TrimControls } from './TrimControls';
import { trimEdit, trimOf, type TrimEdge } from './trim';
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
  const saved = useMemo(() => trimOf(edit, duration), [edit, duration]);
  const [draft, setDraft] = useState<Span | null>(null);
  const trim = draft ?? saved;
  const [wantedView, setView] = useState<Span>({ start: 0, end: duration });
  const view = useMemo(() => clampView(wantedView, duration), [wantedView, duration]);
  const [clock] = useState(() => new Clock(saved.start));
  const [area, room] = useSize();
  const [natural, setNatural] = useState<PictureSize>();

  const player = usePlayer(file, clock, trim, edit, locked);
  const still = useStill(file.id, Math.max(room.width, room.height), Math.min(clock.time, Math.max(0, duration - lastFrameGap)), isVideo && !player.playable);
  const { show: play, toggle } = player;
  const { show: showStill } = still;
  const seek = useCallback((time: number) => {
    play(time);
    showStill(Math.min(time, Math.max(0, duration - lastFrameGap)));
  }, [play, showStill, duration]);

  const changeTrim = (next: Span, edge: TrimEdge, done: boolean) => {
    if (next[edge] !== clock.time) seek(next[edge]);
    setDraft(done ? null : next);
    if (done) onEdit(trimEdit(next, duration));
  };
  const setEdge = (edge: TrimEdge, time: number) => {
    const next = { ...trim, [edge]: time };
    setView(viewHolding(view, time, duration));
    onEdit(trimEdit(next, duration));
  };

  const keys = useLatest((event: KeyboardEvent) => {
    if (locked || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
    const key = event.key.toLowerCase();
    if (key === ' ') {
      // Space on a button or a tick presses it. The crop and the open file have nothing to press, so there it plays.
      if (event.target instanceof HTMLElement && event.target.closest('button:not([aria-label^="Crop,"], [aria-current=true]), input, a, [role=checkbox], [role=button]') && !event.target.matches('input[type=range]')) return;
      event.preventDefault();
      if (!event.repeat) toggle();
    } else if (key === 'i') setEdge('start', clock.time);
    else if (key === 'o') setEdge('end', clock.time);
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
  const noPicture = isVideo && !player.playable && still.source === null;

  const timeline = <Timeline id={file.id} duration={duration} framesPerSecond={file.framesPerSecond} look={isVideo ? 'video' : 'sound'} ratio={size.width / size.height} hasSound={!isVideo || file.hasAudio !== false}
    blank={noPicture} clock={clock} trim={trim} view={view} locked={locked} onTrim={changeTrim} onCancel={() => setDraft(null)} onSeek={seek} onView={setView}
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
    <TrimControls clock={clock} trim={trim} duration={duration} speed={edit.speed ?? 1} tenths={showsTenths(view)} playing={player.playing} playable={player.playable}
      locked={locked} onToggle={toggle} onEdge={setEdge} onReveal={(edge) => setView(viewHolding(view, trim[edge], duration))} />
  </div>;
}
