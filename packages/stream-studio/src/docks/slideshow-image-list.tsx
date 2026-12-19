import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Button, cn, DotsSixVertical, Label, X } from '@lumacast/ui';
import type { SlideshowImage } from '@lumacast/stream-model';

// Pointer movement (px) a handle must travel before a press becomes a drag, as in the Scenes dock.
const DRAG_THRESHOLD = 4;

interface DragState {
  index: number;
  startX: number;
  startY: number;
  active: boolean;
}

export interface SlideshowImageListProps {
  images: readonly SlideshowImage[];
  onMove: (index: number, target: number) => void;
  onRemove: (index: number) => void;
}

/** The images of a slideshow in show order: drag a handle, or press Arrow Up / Arrow Down on it, to reorder. */
export function SlideshowImageList({ images, onMove, onRemove }: SlideshowImageListProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropGap, setDropGap] = useState<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const dropGapRef = useRef(dropGap);
  dropGapRef.current = dropGap;
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const handleRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterMove = useRef<string | null>(null);
  const latest = useRef({ images, onMove });
  latest.current = { images, onMove };

  // Reordering moves the row's element in the DOM, which drops focus; give it back.
  useLayoutEffect(() => {
    const id = focusAfterMove.current;
    if (id === null) return;
    focusAfterMove.current = null;
    handleRefs.current.get(id)?.focus();
  }, [images]);

  useEffect(() => {
    function gapAt(clientY: number): number {
      const { images: current } = latest.current;
      for (let index = 0; index < current.length; index += 1) {
        const row = rowRefs.current.get(current[index]!.assetId);
        if (!row) continue;
        const rect = row.getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) return index;
      }
      return current.length;
    }

    function handlePointerMove(event: PointerEvent) {
      const state = dragRef.current;
      if (!state) return;
      if (!state.active) {
        if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < DRAG_THRESHOLD) return;
        state.active = true;
        setDragIndex(state.index);
      }
      setDropGap(gapAt(event.clientY));
    }

    function handlePointerUp() {
      const state = dragRef.current;
      dragRef.current = null;
      if (state?.active) {
        const gap = dropGapRef.current;
        if (gap !== null) {
          const target = gap > state.index ? gap - 1 : gap;
          if (target !== state.index) {
            focusAfterMove.current = latest.current.images[state.index]?.assetId ?? null;
            latest.current.onMove(state.index, target);
          }
        }
      }
      setDragIndex(null);
      setDropGap(null);
    }

    function cancelDrag() {
      if (!dragRef.current) return;
      dragRef.current = null;
      setDragIndex(null);
      setDropGap(null);
    }

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.isComposing && !event.repeat) cancelDrag();
    }

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', cancelDrag);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', cancelDrag);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const onHandlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, index: number) => {
    if (event.button !== 0) return;
    dragRef.current = { index, startX: event.clientX, startY: event.clientY, active: false };
  };

  const onHandleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : null;
    if (target === null) return;
    event.preventDefault();
    if (target < 0 || target >= images.length) return;
    focusAfterMove.current = images[index]!.assetId;
    onMove(index, target);
  };

  return (
    <div role="list" aria-label="Slideshow images" className="flex flex-col">
      {images.map((image, index) => (
        <div
          key={image.assetId}
          role="listitem"
          ref={(node) => { if (node) rowRefs.current.set(image.assetId, node); else rowRefs.current.delete(image.assetId); }}
          className={cn(
            'flex items-center gap-2 border-y border-transparent',
            dragIndex === index && 'opacity-50',
            dropGap === index && 'border-t-brand',
            dropGap === images.length && index === images.length - 1 && 'border-b-brand',
          )}
        >
          <button
            type="button"
            aria-label={`Move ${image.name}`}
            aria-keyshortcuts="ArrowUp ArrowDown"
            ref={(node) => { if (node) handleRefs.current.set(image.assetId, node); else handleRefs.current.delete(image.assetId); }}
            className={cn('flex shrink-0 touch-none items-center rounded-control text-tertiary outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-focus-ring', dragIndex === null ? 'cursor-grab' : 'cursor-grabbing')}
            onPointerDown={(event) => onHandlePointerDown(event, index)}
            onKeyDown={(event) => onHandleKeyDown(event, index)}
          >
            <DotsSixVertical aria-hidden="true" className="size-icon-sm" />
          </button>
          <Label.sm tone="primary" className="min-w-0 flex-1 truncate" title={image.name}>{image.name}</Label.sm>
          <Button.Icon variant="ghost" size="sm" label={`Remove ${image.name}`} disabled={images.length <= 1} onClick={() => onRemove(index)}><X /></Button.Icon>
        </div>
      ))}
    </div>
  );
}
