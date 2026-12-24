import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '@lumacast/ui';
import { isWholeCrop, moveCrop, resizeCrop, type Crop, type CropHandle, type PictureSize } from '@lumacast/media-model';
import { handleSizes } from './look';

const handles: { id: CropHandle; area: string; marks: string[] }[] = [
  { id: 'n', area: 'inset-x-(--inside) -top-2 h-(--grip) cursor-ns-resize', marks: ['left-1/2 top-0 h-(--thick) w-(--across) -translate-x-1/2'] },
  { id: 's', area: 'inset-x-(--inside) -bottom-2 h-(--grip) cursor-ns-resize', marks: ['left-1/2 bottom-0 h-(--thick) w-(--across) -translate-x-1/2'] },
  { id: 'w', area: 'inset-y-(--inside) -left-2 w-(--grip) cursor-ew-resize', marks: ['left-0 top-1/2 h-(--down) w-(--thick) -translate-y-1/2'] },
  { id: 'e', area: 'inset-y-(--inside) -right-2 w-(--grip) cursor-ew-resize', marks: ['right-0 top-1/2 h-(--down) w-(--thick) -translate-y-1/2'] },
  { id: 'nw', area: '-left-2 -top-2 size-(--corner-grip) cursor-nwse-resize', marks: ['left-0 top-0 h-(--thick) w-(--corner)', 'left-0 top-0 h-(--corner) w-(--thick)'] },
  { id: 'ne', area: '-right-2 -top-2 size-(--corner-grip) cursor-nesw-resize', marks: ['right-0 top-0 h-(--thick) w-(--corner)', 'right-0 top-0 h-(--corner) w-(--thick)'] },
  { id: 'sw', area: '-left-2 -bottom-2 size-(--corner-grip) cursor-nesw-resize', marks: ['left-0 bottom-0 h-(--thick) w-(--corner)', 'left-0 bottom-0 h-(--corner) w-(--thick)'] },
  { id: 'se', area: '-right-2 -bottom-2 size-(--corner-grip) cursor-nwse-resize', marks: ['right-0 bottom-0 h-(--thick) w-(--corner)', 'right-0 bottom-0 h-(--corner) w-(--thick)'] },
];
const marks = handles.flatMap((handle) => handle.marks);
const thirds = ['left-1/3 inset-y-0 w-px', 'left-2/3 inset-y-0 w-px', 'top-1/3 inset-x-0 h-px', 'top-2/3 inset-x-0 h-px'];
const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export interface CropFrameProps {
  /** The crop and the picture as they lie on screen, turned and mirrored, in source pixels. */
  crop: Crop;
  picture: PictureSize;
  /** Screen pixels for one source pixel. */
  scale: number;
  ratio: number | null;
  onCrop(crop: Crop): void;
  onReset(): void;
}

function placeOf(crop: Crop, picture: PictureSize): CSSProperties {
  return {
    left: `${(crop.x / picture.width) * 100}%`, top: `${(crop.y / picture.height) * 100}%`,
    width: `${(crop.width / picture.width) * 100}%`, height: `${(crop.height / picture.height) * 100}%`,
  };
}

/** Dims what a crop leaves out. All there is to see of a crop while it cannot be changed. */
export function CropShade({ crop, picture }: Pick<CropFrameProps, 'crop' | 'picture'>) {
  if (isWholeCrop(crop, picture)) return null;
  return <div data-crop-shade className="pointer-events-none absolute inset-0 overflow-hidden">
    <div className="absolute shadow-[0_0_0_9999px_rgb(0_0_0/0.6)]" style={placeOf(crop, picture)} />
  </div>;
}

/** Always over a picture that can be cropped. At the edges it changes nothing; pulled in, what falls outside is dimmed. */
export function CropFrame({ crop: saved, picture, scale, ratio, onCrop, onReset }: CropFrameProps) {
  const helpId = useId();
  const [draft, setDraft] = useState<Crop | null>(null);
  const grab = useRef<{ crop: Crop; handle: CropHandle | null; x: number; y: number; latest?: Crop } | null>(null);
  const crop = draft ?? saved;
  const cropped = !isWholeCrop(crop, picture);

  const press = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset.handle as CropHandle | undefined;
    event.currentTarget.setPointerCapture(event.pointerId);
    grab.current = { crop, handle: handle ?? null, x: event.clientX, y: event.clientY };
  };
  const move = (event: PointerEvent) => {
    const held = grab.current;
    if (!held) return;
    const dx = (event.clientX - held.x) / scale;
    const dy = (event.clientY - held.y) / scale;
    if (!held.latest && !dx && !dy) return;
    held.latest = held.handle ? resizeCrop(held.crop, held.handle, dx, dy, picture, ratio) : moveCrop(held.crop, dx, dy, picture);
    setDraft(held.latest);
  };
  const end = (keep: boolean) => {
    const held = grab.current;
    grab.current = null;
    setDraft(null);
    if (keep && held?.latest) onCrop(held.latest);
  };
  const step = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey) return;
    if (event.key === 'Backspace' || event.key === 'Delete') { event.preventDefault(); onReset(); return; }
    const arrow = arrows[event.key];
    if (!arrow) return;
    event.preventDefault();
    const [dx, dy] = arrow.map((part) => part * (event.shiftKey ? 10 : 1)) as [number, number];
    onCrop(event.altKey ? resizeCrop(crop, dx ? 'e' : 's', dx, dy, picture, ratio) : moveCrop(crop, dx, dy, picture));
  };

  const name = cropped
    ? `Crop, ${crop.width} by ${crop.height} pixels, ${crop.x} from the left, ${crop.y} from the top`
    : `Crop, whole picture, ${crop.width} by ${crop.height} pixels`;
  return <>
    <CropShade crop={crop} picture={picture} />
    <button type="button" aria-label={name} aria-describedby={helpId}
      onPointerDown={press} onPointerMove={move} onPointerUp={() => end(true)} onPointerCancel={() => end(false)} onLostPointerCapture={() => end(true)}
      onDoubleClick={() => { if (cropped) onReset(); }} onKeyDown={step}
      className={cn('absolute block touch-none select-none outline-none *:pointer-events-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-0', cropped ? 'cursor-move' : 'cursor-default')}
      style={{ ...placeOf(crop, picture), ...handleSizes(crop.width * scale, crop.height * scale) }}>
      {/* A dark edge round everything white, so it can be seen on a white picture. It lies under all of the white. */}
      {marks.map((mark) => <span key={mark} className={cn('absolute shadow-[0_0_0_1px_rgb(0_0_0/0.55)]', mark)} />)}
      <span className={cn('absolute inset-0 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.55),inset_0_0_0_1px_rgb(0_0_0/0.55)]', cropped ? 'border-[1.5px]' : 'border')} />
      {cropped ? thirds.map((line) => <span key={line} className={cn('absolute bg-white opacity-35', line)} />) : null}
      {marks.map((mark) => <span key={mark} className={cn('absolute bg-white', mark)} />)}
      {handles.map(({ id, area }) => <span key={id} data-handle={id} className={cn('pointer-events-auto! absolute', area)} />)}
    </button>
    <span id={helpId} hidden>Arrows move it. Hold Option or Alt to resize it. Delete shows the whole picture.</span>
    <span className="sr-only" role="status">{draft ? '' : name}</span>
  </>;
}
