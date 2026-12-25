import type { Photo } from '@lumacast/photo-model';
import { PointContextMenu, ScrollArea, usePointContextMenu } from '@lumacast/ui';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { keepsKey } from '../shortcuts';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { shownPhotos } from '../state/view';
import { GAP, PAD, grid, strip } from './layout';
import { photoMenu } from './menu';
import { PhotoTile } from './PhotoTile';

/** The photos of this view: rows that run down in Library, one strip in Edit. Another `list` is looked at from the open photo again. */
export function Tiles({ rows = false, list, onOpen }: { rows?: boolean; list: string; onOpen?: () => void }) {
  const store = useStore();
  const session = useSession();
  const photos = useFlux(shownPhotos);
  const active = useFlux((state) => state.active);
  const selected = useFlux((state) => state.selected);
  const size = useFlux((state) => state.prefs.tileSize);
  const menu = usePointContextMenu();
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [scroll, setScroll] = useState(0);
  const chosen = new Set(selected);

  useLayoutEffect(() => {
    const element = box.current!;
    const read = () => setRoom({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(read);
    observer.observe(element);
    read();
    return () => observer.disconnect();
  }, [rows]);
  const layout = rows ? grid(photos.length, room, scroll, size) : strip(photos.length, room, scroll);
  const index = photos.findIndex(({ id }) => id === active);
  const place = (at: number) =>
    rows
      ? {
          left: PAD + (at % layout.columns) * (layout.tileWidth + GAP),
          top: PAD + Math.floor(at / layout.columns) * (layout.tileHeight + GAP),
        }
      : { left: PAD + at * (layout.tileWidth + GAP), top: PAD };

  // The open photo stays in sight. Photos that arrive before it move it, and the list follows without a jump.
  const seen = useRef<{ id: string | null; at: number; shape: string }>({ id: null, at: 0, shape: '' });
  useLayoutEffect(() => {
    const element = box.current!;
    if (index < 0 || !room.width) return;
    const at = place(index);
    const start = rows ? at.top : at.left;
    const length = rows ? layout.tileHeight : layout.tileWidth;
    const side = rows ? 'scrollTop' : 'scrollLeft';
    const space = rows ? room.height : room.width;
    // Another filter or order is another list: the open photo is looked up again.
    const shape = `${rows}/${layout.tileWidth}/${list}`;
    const { gridAt } = store.get();
    let before = seen.current;
    // Coming back to the grid starts where it was left.
    if (rows && !before.shape && gridAt?.shape === shape) {
      element.scrollTop = gridAt.top;
      before = { id: null, at: 0, shape };
    }
    if (before.id === active && before.shape === shape && before.at !== start) element[side] += start - before.at;
    else if (before.id !== active || before.shape !== shape) {
      if (before.shape !== shape) element[side] = start - (space - length) / 2;
      else if (start - PAD < element[side]) element[side] = start - PAD - (rows ? 0 : length / 2);
      else if (start + length + PAD > element[side] + space) element[side] = start + length + PAD - space + (rows ? 0 : length / 2);
      if (element.contains(document.activeElement))
        element.querySelector<HTMLElement>(`[data-photo="${active}"]`)?.focus({ preventScroll: true });
    }
    seen.current = { id: active, at: start, shape };
  });

  useLayoutEffect(() => {
    const element = box.current!;
    return () => {
      if (rows) store.set({ gridAt: { shape: seen.current.shape, top: element.scrollTop } });
    };
  }, [rows, store]);

  // The first click of a double-click leaves only that photo selected. The ones selected before it still come along.
  const before = useRef<readonly string[]>([]);
  const click = useCallback(
    (photo: Photo, event: MouseEvent) => {
      if (event.detail <= 1) before.current = store.get().selected;
      session.select(photo.id, event);
    },
    [session, store],
  );
  const open = useCallback(
    (photo: Photo) => {
      if (!onOpen) return;
      if (before.current.length > 1 && before.current.includes(photo.id)) session.open(photo.id, before.current);
      onOpen();
    },
    [session, onOpen],
  );
  const flag = useCallback(
    (photo: Photo, next: Photo['flag']) => {
      if (!store.get().selected.includes(photo.id)) session.select(photo.id);
      void session.mark({ flag: next });
    },
    [session, store],
  );
  const rate = useCallback(
    (photo: Photo, rating: number) => {
      if (!store.get().selected.includes(photo.id)) session.select(photo.id);
      void session.mark({ rating });
    },
    [session, store],
  );
  const { show } = menu;
  const context = useCallback(
    (photo: Photo, event: MouseEvent) => {
      if (!store.get().selected.includes(photo.id)) session.select(photo.id);
      show(event);
    },
    [session, store, show],
  );
  // Up and down go through the rows, wherever the keys belong to the photos.
  const { columns } = layout;
  useEffect(() => {
    if (!rows) return;
    function down(event: KeyboardEvent) {
      if (
        (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        keepsKey(event.target, event.key)
      )
        return;
      event.preventDefault();
      session.go(event.key === 'ArrowUp' ? -columns : columns, event.shiftKey);
    }
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, [rows, columns, session]);

  return (
    <>
      <ScrollArea
        key={rows ? 'rows' : 'strip'}
        orientation={rows ? 'vertical' : 'horizontal'}
        className="size-full"
        viewportRef={box}
        viewportRole="group"
        aria-label="Photos in this shoot"
        viewportProps={{
          tabIndex: -1,
          onScroll: ({ currentTarget }) => setScroll(rows ? currentTarget.scrollTop : currentTarget.scrollLeft),
          onWheel: rows
            ? undefined
            : (event) => {
                if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
              },
        }}
      >
        <div className="relative" style={rows ? { height: layout.length } : { width: layout.length, height: room.height }}>
          {photos.slice(layout.first, layout.last).map((photo, offset) => (
            <PhotoTile
              key={photo.id}
              photo={photo}
              active={photo.id === active}
              selected={chosen.has(photo.id)}
              {...place(layout.first + offset)}
              width={layout.tileWidth}
              height={layout.tileHeight}
              onClick={click}
              onOpen={open}
              onMenu={context}
              {...(rows ? { onFlag: flag, onRate: rate } : {})}
            />
          ))}
        </div>
      </ScrollArea>
      <PointContextMenu
        open={menu.open}
        position={menu.position}
        onClose={menu.close}
        label="Photo"
        entries={menu.open ? photoMenu(store, session) : []}
      />
    </>
  );
}
