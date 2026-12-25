import { imageToFrame, shownCrop, type Crop } from '@lumacast/photo-model';
import { cn } from '@lumacast/ui';
import type { CSSProperties, KeyboardEvent } from 'react';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';
import { aspectOf, moveCrop, orWhole, resizeCrop, shapeOf, type Handle } from './crop-frame';
import { useDrag } from './place';
import type { OverlayProps } from './Stage';

const HANDLES: readonly (Handle & { area: string; marks: readonly string[] })[] = [
  { x: 0, y: -1, area: 'inset-x-4 -top-2 h-5 cursor-ns-resize', marks: ['left-1/2 top-0 h-0.75 w-7 -translate-x-1/2'] },
  { x: 0, y: 1, area: 'inset-x-4 -bottom-2 h-5 cursor-ns-resize', marks: ['left-1/2 bottom-0 h-0.75 w-7 -translate-x-1/2'] },
  { x: -1, y: 0, area: 'inset-y-4 -left-2 w-5 cursor-ew-resize', marks: ['left-0 top-1/2 h-7 w-0.75 -translate-y-1/2'] },
  { x: 1, y: 0, area: 'inset-y-4 -right-2 w-5 cursor-ew-resize', marks: ['right-0 top-1/2 h-7 w-0.75 -translate-y-1/2'] },
  { x: -1, y: -1, area: '-left-2 -top-2 size-7 cursor-nwse-resize', marks: ['left-0 top-0 h-0.75 w-5', 'left-0 top-0 h-5 w-0.75'] },
  { x: 1, y: -1, area: '-right-2 -top-2 size-7 cursor-nesw-resize', marks: ['right-0 top-0 h-0.75 w-5', 'right-0 top-0 h-5 w-0.75'] },
  { x: -1, y: 1, area: '-left-2 -bottom-2 size-7 cursor-nesw-resize', marks: ['left-0 bottom-0 h-0.75 w-5', 'left-0 bottom-0 h-5 w-0.75'] },
  {
    x: 1,
    y: 1,
    area: '-right-2 -bottom-2 size-7 cursor-nwse-resize',
    marks: ['right-0 bottom-0 h-0.75 w-5', 'right-0 bottom-0 h-5 w-0.75'],
  },
];
const THIRDS = ['left-1/3 inset-y-0 w-px', 'left-2/3 inset-y-0 w-px', 'top-1/3 inset-x-0 h-px', 'top-2/3 inset-x-0 h-px'];
const EDGE = 'shadow-[0_0_0_1px_rgb(0_0_0/0.55)]';
const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** The frame lies at the photo's edges from the start. Dragging inside moves it, dragging outside turns the photo. */
export function CropOverlay({
  photo,
  recipe,
  place,
  dim,
}: OverlayProps & { /** The whole photo is there, not only the part inside the frame. */ dim: boolean }) {
  const session = useSession();
  const chosen = useFlux((state) => state.shape);
  const { box } = place;
  const crop = shownCrop(photo, recipe);
  const shape = chosen ?? shapeOf(recipe.crop, photo, recipe);
  const aspect = aspectOf(shape, photo, recipe);
  const ids = [photo.id];
  const save = (next: Crop) =>
    void session.edit({ crop: recipe.straighten || recipe.perspectiveX || recipe.perspectiveY ? next : orWhole(next) }, ids);

  const drag = useDrag((_start, event) => {
    // The press is kept from the browser, so the focus has to be moved by hand.
    if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true });
    const at = event.target instanceof HTMLElement ? event.target.dataset.handle : undefined;
    const handle = at === undefined ? null : HANDLES[Number(at)]!;
    let now = crop;
    return {
      onMove({ dx, dy, shift }) {
        const across = dx / box.width;
        const down = dy / box.height;
        now = handle
          ? resizeCrop(
              crop,
              handle,
              across,
              down,
              aspect ?? (shift ? (crop.width * box.width) / (crop.height * box.height) : null),
              photo,
              recipe,
            )
          : moveCrop(crop, across, down, photo, recipe);
        session.draft({ crop: now }, ids);
      },
      onEnd: (_point, moved) => {
        if (moved) save(now);
      },
      onCancel: session.cancelDraft,
    };
  });
  // The photo turns about its own middle, so the angle is measured from there.
  const turn = useDrag((start) => {
    const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const angle = (x: number, y: number) => (Math.atan2(y - middle.y, x - middle.x) * 180) / Math.PI;
    const from = angle(start.x, start.y);
    let now = recipe.straighten;
    return {
      onMove({ x, y }) {
        const by = ((angle(x, y) - from + 540) % 360) - 180;
        now = Math.max(-45, Math.min(45, Math.round((recipe.straighten + by) * 10) / 10));
        session.draft({ straighten: now }, ids);
      },
      onEnd: (_point, moved) => {
        if (moved) void session.edit({ straighten: now }, ids);
      },
      onCancel: session.cancelDraft,
    };
  });
  function key(event: KeyboardEvent) {
    const by = ARROWS[event.key];
    if (!by) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 0.05 : 0.005;
    save(
      event.altKey
        ? resizeCrop(crop, { x: by[0] ? 1 : 0, y: by[1] ? 1 : 0 }, by[0] * step, by[1] * step, aspect, photo, recipe)
        : moveCrop(crop, by[0] * step, by[1] * step, photo, recipe),
    );
  }

  // The dimmed part ends at the photo's own edge, also when it is turned.
  const corners = (
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ] as const
  ).map((corner) => {
    const [x, y] = imageToFrame(corner, photo, recipe);
    return `${box.left + x * box.width},${box.top + y * box.height}`;
  });
  const hole: CSSProperties = {
    left: box.left + crop.x * box.width,
    top: box.top + crop.y * box.height,
    width: crop.width * box.width,
    height: crop.height * box.height,
  };
  const { left, top, width, height } = hole as Record<'left' | 'top' | 'width' | 'height', number>;
  const right = left + width;
  const bottom = top + height;
  return (
    <>
      <svg aria-hidden="true" className="absolute inset-0 size-full cursor-crosshair touch-none" onPointerDown={turn}>
        {/* Perspective can push the photo past its frame, where nothing is drawn. */}
        <clipPath id="crop-frame">
          <rect
            x={box.left}
            y={box.top}
            width={box.width}
            height={box.height}
            transform={`rotate(${recipe.straighten} ${box.left + box.width / 2} ${box.top + box.height / 2})`}
          />
        </clipPath>
        <path
          clipPath="url(#crop-frame)"
          fillRule="evenodd"
          className={cn('fill-(--color-black)', dim ? 'opacity-60' : 'opacity-0')}
          d={`M${corners.join('L')}ZM${left},${top}H${right}V${bottom}H${left}Z`}
        />
      </svg>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- arrows move and resize the crop */}
      <div
        data-own-keys=""
        role="group"
        aria-label={`Crop, ${Math.round(crop.width * 100)} by ${Math.round(crop.height * 100)} percent`}
        aria-describedby="crop-keys"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the arrow keys work on it
        tabIndex={0}
        onPointerDown={drag}
        onKeyDown={key}
        onDoubleClick={() => {
          if (recipe.crop) session.setShape({ id: 'original', swap: false });
        }}
        className="absolute cursor-move touch-none outline-none *:pointer-events-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        style={hole}
      >
        {HANDLES.flatMap(({ marks }) => marks).map((mark) => (
          <span key={mark} className={cn('absolute', EDGE, mark)} />
        ))}
        <span className={cn('absolute inset-0 border border-(--color-white)', EDGE)} />
        {THIRDS.map((line) => (
          <span key={line} className={cn('absolute bg-(--color-white) opacity-35', line)} />
        ))}
        {HANDLES.flatMap(({ marks }) => marks).map((mark) => (
          <span key={mark} className={cn('absolute bg-(--color-white)', mark)} />
        ))}
        {HANDLES.map(({ area }, index) => (
          <span key={area} data-handle={index} className={cn('pointer-events-auto! absolute', area)} />
        ))}
      </div>
      <span id="crop-keys" hidden>
        Arrows move it. With Alt they resize it.
      </span>
    </>
  );
}
