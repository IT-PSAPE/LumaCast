import { Button, cn, Label, Spinner, TextBlock } from '@lumacast/ui';
import { coversSomething, frameSize, isRawFile, outputSize, shownCrop, type Photo, type Recipe, type Size } from '@lumacast/photo-model';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { ViewRequest } from '../../shared/desktop-api';
import { Thumb } from '../photos/Thumb';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { activePhoto, activeRecipe, isEdited, originalRecipe, shownPhotos } from '../state/view';
import { CropOverlay } from './CropOverlay';
import { prepare, stopPreparing, useFrame } from './frames';
import { MaskOverlay } from './MaskOverlay';
import { Picture } from './Picture';
import { placeOf, useDrag, type Place } from './place';
import { RetouchOverlay } from './RetouchOverlay';
import { boxOf, fitScale, seenRegion, settle, zoomAt, type Box } from './view';

const MARGIN = 16;
const CROP_MARGIN = 44;

export function Stage({ onOpen }: { onOpen?: () => void }) {
  const photo = useFlux(activePhoto);
  const recipe = useFlux(activeRecipe);
  const room = useRef<HTMLElement>(null);
  const size = useSize(room);
  return (
    <section
      ref={room}
      aria-label="Photo"
      data-stage=""
      className="relative min-h-0 min-w-0 flex-1 touch-none select-none overflow-hidden bg-primary"
    >
      {photo && recipe && size ? <View key={photo.id} photo={photo} recipe={recipe} room={size} onOpen={onOpen} /> : null}
      {photo ? null : <Nothing />}
    </section>
  );
}

function Nothing() {
  const filter = useFlux((state) => (state.view === 'edit' ? null : state.filter));
  const words = {
    all: 'No photos in this shoot',
    picks: 'No picks yet',
    unflagged: 'Every photo has a flag',
    rejects: 'No rejects',
    starred: 'No photos with these stars',
  };
  return (
    <div className="flex size-full items-center justify-center">
      <Label.sm tone="muted">{filter ? words[filter] : 'No photos fit this filter'}</Label.sm>
    </div>
  );
}

function View({ photo, recipe: edited, room, onOpen }: { photo: Photo; recipe: Recipe; room: Size; onOpen?: () => void }) {
  const store = useStore();
  const session = useSession();
  const tool = useFlux((state) => state.tool);
  const zoom = useFlux((state) => state.zoom);
  const compare = useFlux((state) => state.compare);
  const clipping = useFlux((state) => state.clipping);
  const picking = useFlux((state) => state.picking);
  const mask = useFlux((state) => state.mask);
  const showMask = useFlux((state) => state.showMask);
  const hand = useHeldSpace();
  const ratio = window.devicePixelRatio;
  const cropping = tool === 'crop' && !compare;
  const margin = cropping ? CROP_MARGIN : MARGIN;
  const before = useMemo(() => originalRecipe(photo, edited), [photo, edited]);
  const recipe = compare ? before : edited;

  const picture = cropping ? frameSize(photo, recipe) : outputSize(photo, recipe);
  const view = cropping ? 'fit' : zoom;
  const box = boxOf(room, picture, view, margin, ratio);
  const place = placeOf(photo, recipe, box, picture, cropping);

  const { shown: base, settled, failed, retry } = useFrame(fitRequest(photo, recipe, room, ratio, cropping));
  const region = view === 'fit' ? null : seenRegion(room, box);
  const { shown: detail } = useFrame(
    region && view !== 'fit'
      ? {
          id: photo.id,
          recipe,
          region,
          lane: 'detail',
          ...(view.scale < 1 ? { maxEdge: Math.round(Math.max(picture.width, picture.height) * view.scale) } : {}),
        }
      : null,
  );
  const { shown: strength } = useFrame(
    mask && showMask && !compare && tool === 'masks' && recipe.masks.some((one) => one.id === mask && coversSomething(one))
      ? { ...fitRequest(photo, recipe, room, ratio, false), histogram: false, maskId: mask, lane: 'mask' }
      : null,
  );
  useEffect(() => {
    if (base?.frame.histogram && !compare) store.set({ histogram: { id: base.id, counts: base.frame.histogram } });
  }, [base, compare, store]);
  useNeighbours(photo, room, ratio, settled && !cropping);
  useEffect(() => {
    lastRoom = room;
  }, [room]);

  const tilt = cropping && recipe.straighten ? recipe.straighten : 0;
  const late = useLate(!base && !failed, 500);
  // A RAW file takes a while to read. The camera's own picture is sharp and close to it, unless the photo was edited. Not for photos that are only passed.
  const preview = useLate(!base && hasPreview(photo), 80);
  const mode = clipping ? 'clipping' : 'plain';
  const surface = useRef<HTMLDivElement>(null);
  const now = useRef({ box, picture });
  useLayoutEffect(() => {
    now.current = { box, picture };
  });

  useEffect(() => {
    const element = surface.current?.parentElement;
    if (!element) return;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      if (store.get().tool === 'crop') return;
      const { box: at, picture: whole } = now.current;
      const zoomed = store.get().zoom;
      if (event.ctrlKey || event.metaKey) {
        const rect = element!.getBoundingClientRect();
        const scale = (at.width / whole.width) * ratio;
        store.set({
          zoom: zoomAt(
            room,
            whole,
            at,
            { x: event.clientX - rect.left, y: event.clientY - rect.top },
            scale * Math.exp(-event.deltaY * 0.01),
            ratio,
            MARGIN,
          ),
        });
      } else if (zoomed !== 'fit') {
        store.set({ zoom: settle(room, at, { ...zoomed, x: zoomed.x + event.deltaX / at.width, y: zoomed.y + event.deltaY / at.height }) });
      }
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [store, room, ratio]);

  const pan = useDrag((start) => {
    const from = store.get().zoom;
    const at = box;
    return {
      onMove: ({ dx, dy }) => {
        if (from !== 'fit') store.set({ zoom: settle(room, at, { ...from, x: from.x - dx / at.width, y: from.y - dy / at.height }) });
      },
      onEnd: (_point, moved) => {
        if (moved || hand) return;
        const inside = start.x >= at.left && start.x <= at.left + at.width && start.y >= at.top && start.y <= at.top + at.height;
        if (!inside) return;
        if (picking) {
          void session.pickBalance(place.toImage(start.x, start.y));
          return;
        }
        store.set({ zoom: from === 'fit' ? zoomAt(room, picture, at, start, 1, ratio, MARGIN) : 'fit' });
      },
      onCancel: () => store.set({ zoom: from }),
    };
  });
  const small = fitScale(room, picture, margin, ratio) * ratio >= 1;
  const cursor = picking
    ? 'cursor-crosshair'
    : hand || view !== 'fit'
      ? 'cursor-grab active:cursor-grabbing'
      : small
        ? 'cursor-default'
        : 'cursor-zoom-in';
  const shared = { photo, recipe, place, room };

  return (
    <>
      <div ref={surface} className="absolute inset-0 overflow-hidden">
        <div className="absolute" style={{ ...at(box), ...(tilt && base ? { transform: `rotate(${tilt}deg)` } : {}) }}>
          {base ? (
            <Picture frame={base.frame} mode={mode} className="size-full" />
          ) : (
            <>
              <div className="absolute bg-tertiary" style={cropping ? part(shownCrop(photo, recipe)) : FILL} />
              <Thumb exact photo={photo} className="absolute" style={cropping ? part(shownCrop(photo, recipe)) : FILL} />
              {preview ? (
                <img alt="" draggable={false} src={window.lumaflux.previewUrl(photo.id)} className="absolute" style={FILL} />
              ) : null}
            </>
          )}
          {detail && base && detail.request.region && view !== 'fit' && sameShape(detail.recipe, recipe) ? (
            <Picture
              frame={detail.frame}
              mode={mode}
              className={cn('absolute', view.scale >= 2 && '[image-rendering:pixelated]')}
              style={part(detail.request.region)}
            />
          ) : null}
          {strength ? <Picture frame={strength.frame} mode="tint" className="absolute inset-0 size-full" /> : null}
        </div>
      </div>
      {/* Zoom and pan also have keys and buttons. */}
      {cropping ? null : <div className={cn('absolute inset-0', cursor)} onPointerDown={pan} onDoubleClick={onOpen} />}
      {compare || hand ? null : (
        <>
          {tool === 'crop' ? <CropOverlay {...shared} dim={base !== null} /> : null}
          {tool === 'retouch' ? <RetouchOverlay {...shared} /> : null}
          {tool === 'masks' && mask ? <MaskOverlay {...shared} maskId={mask} /> : null}
        </>
      )}
      {late ? (
        <Spinner size="sm" label="Drawing the photo" className="pointer-events-none absolute bottom-3 right-3 text-secondary" />
      ) : null}
      {failed ? (
        <div
          role="status"
          className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-control border border-primary bg-primary py-1.5 pl-3 pr-1.5"
        >
          <Label.sm>This photo could not be drawn</Label.sm>
          <Button size="sm" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : null}
      {compare ? (
        <TextBlock
          className="pointer-events-none absolute rounded-control bg-overlay-scrim px-2 py-1 text-label-sm"
          style={{ left: Math.max(box.left, 0) + 8, top: Math.max(box.top, 0) + 8 }}
        >
          Before
        </TextBlock>
      ) : null}
    </>
  );
}

export interface OverlayProps {
  photo: Photo;
  recipe: Recipe;
  place: Place;
  room: Size;
}

const FILL: CSSProperties = { inset: 0, width: '100%', height: '100%' };
const at = ({ left, top, width, height }: Box): CSSProperties => ({ left, top, width, height });
const part = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }): CSSProperties => ({
  left: `${x * 100}%`,
  top: `${y * 100}%`,
  width: `${width * 100}%`,
  height: `${height * 100}%`,
});
const sameShape = (a: Recipe, b: Recipe) =>
  a.crop === b.crop && a.rotation === b.rotation && a.straighten === b.straighten && a.flipX === b.flipX && a.flipY === b.flipY;

/** The whole picture at the size it has on the stage. The crop tool shows the whole photo and tilts it itself, so no corner is cut off and turning is instant. */
function fitRequest(photo: Photo, recipe: Recipe, room: Size, ratio: number, uncropped: boolean): ViewRequest {
  const picture = uncropped ? frameSize(photo, recipe) : outputSize(photo, recipe);
  const scale = fitScale(room, picture, uncropped ? CROP_MARGIN : MARGIN, ratio) * ratio;
  const maxEdge = Math.max(1, Math.round(Math.max(picture.width, picture.height) * scale));
  return {
    id: photo.id,
    recipe: uncropped ? { ...recipe, crop: null, straighten: 0 } : recipe,
    maxEdge,
    histogram: true,
    lane: 'stage',
    ...(uncropped ? { uncropped } : {}),
  };
}

/** True once something has taken this long. */
function useLate(waiting: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setLate(true), ms);
    return () => {
      window.clearTimeout(timer);
      setLate(false);
    };
  }, [waiting, ms]);
  return waiting && late;
}

const hasPreview = (photo: Photo) => isRawFile(photo.path) && !isEdited(photo);
/** Held here, or the browser lets go of them before they are shown. */
const previewsAhead: HTMLImageElement[] = [];

/** Makes the next two photos and the one before ready once this one is on the stage. Their cameras' pictures do not wait for that. */
function useNeighbours(photo: Photo, room: Size, ratio: number, ready: boolean) {
  const store = useStore();
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const shown = shownPhotos(store.get());
      const index = shown.findIndex(({ id }) => id === photo.id);
      const next = shown.slice(index + 1, index + 3).filter(hasPreview);
      previewsAhead.splice(0, 2, ...next.map(({ id }) => Object.assign(new Image(), { src: window.lumaflux.previewUrl(id) })));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [photo.id, store]);
  useEffect(() => {
    if (!ready) return;
    const shown = shownPhotos(store.get());
    const index = shown.findIndex(({ id }) => id === photo.id);
    const next = [shown[index + 1], shown[index + 2], shown[index - 1]].filter((one) => one !== undefined);
    // Not for photos that are only passed.
    const timer = window.setTimeout(() => void prepare(next.map((one) => fitRequest(one, one.recipe, room, ratio, false))), 150);
    return () => {
      window.clearTimeout(timer);
      stopPreparing();
    };
  }, [photo.id, room, ratio, ready, store]);
}

/** Where a photo was last shown large. Before that a guess will do: the file is read by then, and a picture of another size stands in. */
let lastRoom: Size | null = null;

/** For the grid: has the photo that is chosen there ready for when it is opened. Not for photos that are only passed. */
export function StageAhead() {
  const photo = useFlux(activePhoto);
  useEffect(() => {
    if (!photo) return;
    const timer = window.setTimeout(() => {
      const room = lastRoom ?? { width: window.innerWidth * 0.7, height: window.innerHeight * 0.7 };
      void prepare([fitRequest(photo, photo.recipe, room, window.devicePixelRatio, false)], 'grid-ahead');
    }, 250);
    return () => {
      window.clearTimeout(timer);
      stopPreparing();
    };
  }, [photo]);
  return null;
}

function useSize(element: RefObject<HTMLElement | null>): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    if (!element.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      setSize((old) => (old?.width === width && old.height === height ? old : { width, height }));
    });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element]);
  return size;
}

/** Space turns every tool into the hand. */
function useHeldSpace(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const change = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      if (event.type === 'keyup') {
        setHeld(false);
        return;
      }
      if (event.target instanceof HTMLElement && event.target.closest('button, input, textarea, [role], [contenteditable]')) return;
      event.preventDefault();
      setHeld(true);
    };
    const end = () => setHeld(false);
    window.addEventListener('keydown', change);
    window.addEventListener('keyup', change);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('keydown', change);
      window.removeEventListener('keyup', change);
      window.removeEventListener('blur', end);
    };
  }, []);
  return held;
}
