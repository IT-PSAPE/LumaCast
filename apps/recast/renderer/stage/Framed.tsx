import { useId, type ReactNode } from 'react';
import { cn } from '@lumacast/ui';
import { isWholeCrop, type Crop, type PictureSize } from '@lumacast/media-model';
import type { FileEdit } from '../../shared/api';
import { CropFrame, CropShade } from './CropFrame';
import { useSize } from './hooks';
import { cropOfSource, cropOnScreen, fitInto, lightExponent, lookFilter, turnedSize } from './look';

export interface FramedProps {
  source: PictureSize;
  edit: FileEdit;
  /** Shape the crop keeps, in the source before it is turned. */
  ratio: number | null;
  locked: boolean;
  /** The result has no picture. It keeps its place, faded, with nothing to crop. */
  off?: boolean;
  onEdit(change: Partial<FileEdit>): void;
  onRatioCleared(): void;
  /** Lies over the picture, upright. */
  note?: string;
  /** The picture itself, told how large it is drawn. */
  children(drawn: PictureSize): ReactNode;
}

/** A picture fitted to the room there is, turned, mirrored and coloured as it will come out, with its crop. */
export function Framed({ source, edit, ratio, locked, off, onEdit, onRatioCleared, note, children }: FramedProps) {
  const [area, room] = useSize();
  const lightId = useId();
  const { rotation = 0, mirrored = false, light = 0 } = edit;
  const onSide = rotation === 90 || rotation === 270;
  const turned = turnedSize(source, rotation);
  const box = fitInto(turned, room);
  const drawn = onSide ? { width: box.height, height: box.width } : box;
  const shownRatio = ratio && onSide ? 1 / ratio : ratio;
  const whole: Crop = { x: 0, y: 0, ...source };
  const shownCrop = cropOnScreen(edit.crop ?? whole, source, rotation, mirrored);
  const saveCrop = (shown: Crop) => {
    const crop = cropOfSource(shown, source, rotation, mirrored);
    onEdit({ crop: isWholeCrop(crop, source) ? undefined : crop });
  };
  const reset = () => {
    onEdit({ crop: undefined });
    // Also for a free crop, which is Original again once it is whole.
    onRatioCleared();
  };
  const exponent = lightExponent(light);

  return <div ref={area} className="relative min-h-0 min-w-0 flex-1">
    {light ? <svg aria-hidden className="absolute size-0"><filter id={lightId} colorInterpolationFilters="sRGB"><feComponentTransfer>
      <feFuncR type="gamma" exponent={exponent} /><feFuncG type="gamma" exponent={exponent} /><feFuncB type="gamma" exponent={exponent} />
    </feComponentTransfer></filter></svg> : null}
    {box.width && box.height ? <div className="absolute inset-0 m-auto" style={box}>
      <div className={cn('absolute left-1/2 top-1/2', off && 'opacity-30')} style={{
        ...drawn, translate: '-50% -50%', transform: `${mirrored ? 'scaleX(-1) ' : ''}rotate(${rotation}deg)`, filter: lookFilter(edit, lightId),
      }}>{children(drawn)}</div>
      {off ? null : locked ? <CropShade crop={shownCrop} picture={turned} />
        : <CropFrame crop={shownCrop} picture={turned} scale={box.width / turned.width} ratio={shownRatio} onCrop={saveCrop} onReset={reset} />}
      {note ? <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3">
        <span className="rounded-control bg-black/60 px-2 py-1 text-center text-body-sm text-white">{note}</span>
      </div> : null}
    </div> : null}
  </div>;
}
