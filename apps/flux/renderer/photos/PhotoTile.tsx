import type { Photo } from '@lumacast/photo-model';
import { cn, Rating } from '@lumacast/ui';
import { Flag, SlidersHorizontal, Star, XCircle } from '@phosphor-icons/react';
import { memo, type MouseEvent } from 'react';
import { isEdited } from '../state/view';
import { FlagButtons } from './Flags';
import { Thumb } from './Thumb';

/** A narrower tile has only the flags; the stars have keys. */
const ROOM_FOR_STARS = 156;

interface Props {
  photo: Photo;
  active: boolean;
  selected: boolean;
  /** Its place, as numbers: an object would be another one each time, and every tile would be drawn again. */
  left: number;
  top: number;
  width: number;
  height: number;
  onClick: (photo: Photo, event: MouseEvent) => void;
  onOpen: (photo: Photo) => void;
  onMenu: (photo: Photo, event: MouseEvent) => void;
  /** Without these the tile only shows its marks. */
  onFlag?: (photo: Photo, flag: Photo['flag']) => void;
  onRate?: (photo: Photo, rating: number) => void;
}

export const PhotoTile = memo(function PhotoTile({
  photo,
  active,
  selected,
  left,
  top,
  width,
  height,
  onClick,
  onOpen,
  onMenu,
  onFlag,
  onRate,
}: Props) {
  const { flag, rating } = photo;
  const edited = isEdited(photo);
  const words = [photo.name, flag === 'pick' && 'pick', flag === 'reject' && 'reject', rating > 0 && `${rating} stars`, edited && 'edited']
    .filter(Boolean)
    .join(', ');
  const hides = onFlag && 'group-hover/photo:invisible';
  return (
    <div
      className={cn('group/photo absolute overflow-hidden rounded-hairline bg-tertiary', selected && 'bg-surface-pressed')}
      style={{ left, top, width, height }}
    >
      <button
        type="button"
        data-photo={photo.id}
        aria-label={words}
        aria-pressed={selected}
        title={photo.name}
        tabIndex={active ? 0 : -1}
        onClick={(event) => onClick(photo, event)}
        onDoubleClick={() => onOpen(photo)}
        onContextMenu={(event) => onMenu(photo, event)}
        className="block size-full outline-none"
      >
        <Thumb photo={photo} className={cn('size-full object-contain', flag === 'reject' && 'opacity-30 grayscale')} />
      </button>
      {/* The marks sit on the photo itself, so they carry their own shade. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1 bg-linear-to-t from-(--color-black)/75 to-transparent px-1.5 pb-1 pt-4 text-(--color-white)"
      >
        {flag ? (
          <span className={cn(hides, flag === 'pick' ? 'text-success' : 'text-error')}>
            {flag === 'pick' ? (
              <Flag weight="fill" className="size-button-glyph" />
            ) : (
              <XCircle weight="fill" className="size-button-glyph" />
            )}
          </span>
        ) : null}
        {rating ? (
          <span className={cn('flex items-center gap-0.5 text-caption font-semibold tabular-nums', hides)}>
            {rating}
            <Star weight="fill" className="size-2.5 text-warning" />
          </span>
        ) : null}
        {edited ? <SlidersHorizontal weight="bold" className={cn('ml-auto size-icon-sm', hides)} /> : null}
      </div>
      {onFlag ? (
        <div className="absolute bottom-1 left-1 hidden items-center rounded-control bg-primary group-hover/photo:flex">
          <FlagButtons small flag={flag} onFlag={(next) => onFlag(photo, next)} />
          {onRate && width >= ROOM_FOR_STARS ? (
            <Rating
              size="sm"
              label={`Stars of ${photo.name}`}
              className="px-1"
              tabbable={false}
              value={rating}
              onValueChange={(next) => onRate(photo, next)}
            />
          ) : null}
        </div>
      ) : null}
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-0 rounded-hairline',
          active ? 'border-2 border-brand' : selected && 'border border-brand',
        )}
      />
    </div>
  );
});
