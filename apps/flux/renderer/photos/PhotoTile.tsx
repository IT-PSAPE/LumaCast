import type { Photo } from '@lumacast/photo-model';
import { cn } from '@lumacast/ui';
import { Flag, SlidersHorizontal, Star, XCircle } from '@phosphor-icons/react';
import { memo, type CSSProperties, type MouseEvent } from 'react';
import { isEdited } from '../state/view';
import { FlagButtons } from './Flags';
import { Thumb } from './Thumb';

interface Props {
  photo: Photo;
  active: boolean;
  selected: boolean;
  style: CSSProperties;
  onClick: (photo: Photo, event: MouseEvent) => void;
  onOpen: () => void;
  onMenu: (photo: Photo, event: MouseEvent) => void;
  onFlag: (photo: Photo, flag: Photo['flag']) => void;
}

export const PhotoTile = memo(function PhotoTile({ photo, active, selected, style, onClick, onOpen, onMenu, onFlag }: Props) {
  const { flag, rating } = photo, edited = isEdited(photo);
  const words = [photo.name, flag === 'pick' && 'pick', flag === 'reject' && 'reject', rating > 0 && `${rating} stars`, edited && 'edited'].filter(Boolean).join(', ');
  return <div className={cn('group/photo absolute overflow-hidden rounded-hairline bg-tertiary', selected && 'bg-surface-pressed')} style={style}>
    <button type="button" data-photo={photo.id} aria-label={words} aria-pressed={selected} title={photo.name} tabIndex={active ? 0 : -1}
      onClick={(event) => onClick(photo, event)} onDoubleClick={onOpen} onContextMenu={(event) => onMenu(photo, event)} className="block size-full outline-none">
      <Thumb photo={photo} className={cn('size-full object-contain', flag === 'reject' && 'opacity-30 grayscale')} />
    </button>
    {/* The marks sit on the photo itself, so they carry their own shade. */}
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1 p-1 text-(--color-white) *:drop-shadow-[0_0_2px_rgb(0_0_0/0.9)]">
      {flag ? <span className={cn('group-hover/photo:invisible', flag === 'pick' ? 'text-success' : 'text-error')}>{flag === 'pick' ? <Flag weight="fill" className="size-button-glyph" /> : <XCircle weight="fill" className="size-button-glyph" />}</span> : null}
      {rating ? <span className="flex items-center gap-0.5 text-caption font-semibold tabular-nums group-hover/photo:invisible">{rating}<Star weight="fill" className="size-2.5 text-warning" /></span> : null}
      {edited ? <SlidersHorizontal weight="bold" className="ml-auto size-icon-sm" /> : null}
    </div>
    <div className="absolute bottom-1 left-1 hidden rounded-control bg-primary group-hover/photo:block"><FlagButtons small flag={flag} onFlag={(next) => onFlag(photo, next)} /></div>
    <span aria-hidden="true" className={cn('pointer-events-none absolute inset-0 rounded-hairline', active ? 'border-2 border-brand' : selected && 'border border-brand')} />
  </div>;
});
