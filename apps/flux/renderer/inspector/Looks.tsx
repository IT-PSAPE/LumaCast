import { findLook, looks, type Photo, type Recipe } from '@lumacast/photo-model';
import { cn, ScrollArea } from '@lumacast/ui';
import { useEffect, useRef, useState } from 'react';
import type { ViewFrame } from '../../shared/desktop-api';
import { Thumb } from '../photos/Thumb';
import { Picture } from '../stage/Picture';
import { useFlux, useStore } from '../state/store';
import { activePhoto } from '../state/view';
import { ControlSlider } from './ControlSlider';
import { useField, useNumber, useValue } from './use-edits';

const NONE = 'none';
const AMOUNT = { min: 0, max: 100, step: 1 };
type Frames = ReadonlyMap<string, ViewFrame>;
// Looks of the photos visited last, so going back is instant.
const drawn = new Map<string, Frames>();

/** This photo in every look, at full strength. */
export function Looks() {
  const photo = useFlux(activePhoto);
  const look = useField('look');
  const id = useValue(
    (recipe) => recipe.look?.id ?? NONE,
    () => ({}),
  );
  const amount = useNumber(
    (recipe) => recipe.look?.amount ?? 100,
    (recipe, value) => (recipe.look ? { look: { ...recipe.look, amount: value } } : {}),
    AMOUNT,
  );
  const frames = useLookFrames(photo);
  // Null when the selected photos have different looks: then none of them is marked.
  const chosen = id.value;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // By hand: scrollIntoView would move the whole panel as well.
    const strip = list.current;
    const tile = strip?.querySelector<HTMLElement>('[aria-checked=true]');
    if (!strip || !tile) return;
    const start = tile.offsetLeft - 12;
    const end = start + tile.offsetWidth + 24;
    if (start < strip.scrollLeft) strip.scrollLeft = start;
    else if (end > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = end - strip.clientWidth;
  }, [chosen, photo?.id]);
  const choices = [{ id: NONE, name: 'None' }, ...looks];
  return (
    <>
      <ScrollArea
        orientation="horizontal"
        className="-mx-3"
        viewportRef={list}
        viewportClassName="overscroll-y-auto"
        viewportProps={{ tabIndex: -1 }}
      >
        <div role="radiogroup" aria-label="Look" className="relative flex w-max gap-1.5 px-3 pb-2">
          {choices.map(({ id, name }, index) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={chosen === id}
              tabIndex={(chosen ?? NONE) === id ? 0 : -1}
              onClick={() => {
                if (chosen !== id) look.onCommit(id === NONE ? null : { id, amount: 100 });
              }}
              onKeyDown={(event) => {
                const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                const next = by ? event.currentTarget.parentElement?.children[index + by] : null;
                if (next instanceof HTMLElement) {
                  event.preventDefault();
                  next.focus();
                  next.click();
                }
              }}
              className="group/look flex w-20 shrink-0 cursor-pointer flex-col gap-1 outline-none"
            >
              <span
                className={cn(
                  'relative block h-13 w-full overflow-hidden rounded-hairline bg-tertiary after:absolute after:inset-0 after:rounded-hairline group-focus-visible/look:after:border-2 group-focus-visible/look:after:border-focus-ring',
                  chosen === id && 'after:border-2 after:border-brand',
                )}
              >
                {frames.get(id) ? (
                  <Picture frame={frames.get(id)!} className="size-full object-cover" />
                ) : photo ? (
                  <Thumb photo={photo} className="size-full object-cover opacity-30" />
                ) : null}
              </span>
              <span className={cn('truncate text-center text-caption', chosen === id ? 'text-brand' : 'text-secondary')}>{name}</span>
            </button>
          ))}
        </div>
      </ScrollArea>
      <ControlSlider
        {...amount}
        label="Amount"
        {...AMOUNT}
        start={100}
        disabled={!chosen || !findLook(chosen)}
        value={chosen === null ? null : amount.value}
      />
    </>
  );
}

function useLookFrames(photo: Photo | undefined): Frames {
  const store = useStore();
  // After an edit the old pictures of this photo stay until the new ones come in, one by one.
  const [shown, setShown] = useState<{ id: string; frames: Frames } | null>(null);
  // The look itself does not change these pictures; the rest of the recipe does.
  const recipe: Recipe | undefined = photo && { ...photo.recipe, look: null, spots: [], masks: [] };
  const key = photo ? `${photo.id}/${JSON.stringify(recipe)}` : '';
  useEffect(() => {
    if (!photo || !recipe) return;
    const { id: photoId } = photo;
    const ready = drawn.get(key);
    const show = (frames: Frames) =>
      setShown((old) => ({ id: photoId, frames: new Map([...(old?.id === photoId ? old.frames : []), ...frames]) }));
    if (ready) show(ready);
    if (ready?.size === looks.length + 1) return;
    let stopped = false;
    // The stage goes first, and nobody waits for these while going through photos.
    const timer = window.setTimeout(async () => {
      const frames = new Map(ready);
      // Without a lane, so the engine puts them after what is on the stage.
      for (const id of [NONE, ...looks.map((look) => look.id)]) {
        // A slider that moves needs the engine for itself.
        while (!stopped && Object.keys(store.get().drafts).length)
          await new Promise((done) => {
            window.setTimeout(done, 150);
          });
        if (stopped) return;
        if (frames.has(id)) continue;
        const frame = await window.lumaflux
          .render({ id: photoId, recipe: { ...recipe, look: id === NONE ? null : { id, amount: 100 } }, maxEdge: 200 })
          .catch(() => null);
        if (!frame) continue;
        frames.set(id, frame);
        drawn.delete(key);
        drawn.set(key, new Map(frames));
        for (const old of drawn.keys()) {
          if (drawn.size <= 6) break;
          drawn.delete(old);
        }
        if (!stopped) show(frames);
      }
    }, 250);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
    // `key` stands for the photo and its recipe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, store]);
  return shown && shown.id === photo?.id ? shown.frames : NO_FRAMES;
}
const NO_FRAMES: Frames = new Map();
