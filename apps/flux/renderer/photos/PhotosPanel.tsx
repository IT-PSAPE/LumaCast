import type { Photo } from '@lumacast/photo-model';
import { Button, DropdownMenu, DotsThree, Panel, PointContextMenu, ScrollArea, Slider, Tabs, usePointContextMenu } from '@lumacast/ui';
import { SquaresFour } from '@phosphor-icons/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { keepsKey } from '../shortcuts';
import { useSession } from '../state/context';
import { limits } from '../state/prefs';
import { useFlux, useStore, type Filter, type Sort } from '../state/store';
import { shownPhotos } from '../state/view';
import { GAP, PAD, grid, strip } from './layout';
import { photoMenu } from './menu';
import { PhotoTile } from './PhotoTile';

const FILTERS: readonly [Filter, string][] = [['all', 'All'], ['picks', 'Picks'], ['unflagged', 'Unflagged'], ['rejects', 'Rejects']];
const SORTS: readonly [Sort, string][] = [['time', 'Time taken'], ['name', 'Name'], ['rating', 'Stars']];
/** From here on the tray has room for a second row. */
const TWO_ROWS = 220;

/** The photos of the shoot: a strip under the stage, more rows when the tray is higher, or the whole centre as the grid. */
export function PhotosPanel({ whole, actions }: { whole: boolean; actions: ReactNode }) {
  const store = useStore(), session = useSession();
  const filter = useFlux((state) => state.filter), sort = useFlux((state) => state.sort), prefs = useFlux((state) => state.prefs);
  const rows = whole || prefs.photosHeight >= TWO_ROWS;
  return <Panel aria-label="Photos">
    <Panel.Subheader leadingTabs>
      <Tabs value={filter} onValueChange={(value) => session.setFilter(value as Filter)} className="min-w-0 self-stretch">
        <Tabs.List divided={false} aria-label="Show">
          {FILTERS.map(([id, label]) => <Tabs.Tab key={id} value={id}>{label}</Tabs.Tab>)}
        </Tabs.List>
      </Tabs>
      <div className="flex items-center gap-1">
        {rows ? <Slider size="md" className="w-36" label="Size" min={limits.tileSize.min} max={limits.tileSize.max} step={1} value={prefs.tileSize} onValueChange={(tileSize) => session.setPrefs({ tileSize })} /> : null}
        {actions}
        <DropdownMenu align="end" label="Photo list options" trigger={<Button.Icon label="Photo list options" title="Order and options"><DotsThree weight="bold" /></Button.Icon>} entries={[
          { heading: 'Order' },
          ...SORTS.map(([id, label]) => ({ id, label, checked: sort === id, onSelect: () => session.setSort(id) })),
          { separator: true },
          { id: 'advance', label: 'P and X go to the next photo', checked: prefs.advance, onSelect: () => session.setPrefs({ advance: !prefs.advance }) },
        ]} />
        <Button.Icon label="Grid" title="Grid (G)" pressed={whole} onClick={() => store.set({ grid: !whole })}><SquaresFour /></Button.Icon>
      </div>
    </Panel.Subheader>
    <Panel.Body><Tiles rows={rows} size={prefs.tileSize} list={`${filter}/${sort}`} /></Panel.Body>
  </Panel>;
}

function Tiles({ rows, size, list }: { rows: boolean; size: number; list: string }) {
  const store = useStore(), session = useSession();
  const photos = useFlux(shownPhotos), active = useFlux((state) => state.active), selected = useFlux((state) => state.selected);
  const menu = usePointContextMenu();
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 }), [scroll, setScroll] = useState(0);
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
  const place = (at: number) => rows
    ? { left: PAD + (at % layout.columns) * (layout.tileWidth + GAP), top: PAD + Math.floor(at / layout.columns) * (layout.tileHeight + GAP) }
    : { left: PAD + at * (layout.tileWidth + GAP), top: PAD };

  // The open photo stays in sight. Photos that arrive before it move it, and the list follows without a jump.
  const seen = useRef<{ id: string | null; at: number; shape: string }>({ id: null, at: 0, shape: '' });
  useLayoutEffect(() => {
    const element = box.current!;
    if (index < 0 || !room.width) return;
    const at = place(index), start = rows ? at.top : at.left, length = rows ? layout.tileHeight : layout.tileWidth;
    const side = rows ? 'scrollTop' : 'scrollLeft', space = rows ? room.height : room.width;
    // Another filter or order is another list: the open photo is looked up again.
    const shape = `${rows}/${layout.tileWidth}/${list}`, before = seen.current;
    if (before.id === active && before.shape === shape && before.at !== start) element[side] += start - before.at;
    else if (before.id !== active || before.shape !== shape) {
      if (before.shape !== shape) element[side] = start - (space - length) / 2;
      else if (start - PAD < element[side]) element[side] = start - PAD - (rows ? 0 : length / 2);
      else if (start + length + PAD > element[side] + space) element[side] = start + length + PAD - space + (rows ? 0 : length / 2);
      if (element.contains(document.activeElement)) element.querySelector<HTMLElement>(`[data-photo="${active}"]`)?.focus({ preventScroll: true });
    }
    seen.current = { id: active, at: start, shape };
  });

  const click = useCallback((photo: Photo, event: MouseEvent) => session.select(photo.id, event), [session]);
  const open = useCallback(() => store.set((state) => ({ grid: !state.grid && rows ? state.grid : false })), [store, rows]);
  const flag = useCallback((photo: Photo, next: Photo['flag']) => {
    if (!store.get().selected.includes(photo.id)) session.select(photo.id);
    void session.mark({ flag: next });
  }, [session, store]);
  const { show } = menu;
  const context = useCallback((photo: Photo, event: MouseEvent) => {
    if (!store.get().selected.includes(photo.id)) session.select(photo.id);
    show(event);
  }, [session, store, show]);
  // Up and down go through the rows, wherever the keys belong to the photos.
  const { columns } = layout;
  useEffect(() => {
    if (!rows) return;
    function down(event: KeyboardEvent) {
      if ((event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || keepsKey(event.target, event.key)) return;
      event.preventDefault();
      session.go(event.key === 'ArrowUp' ? -columns : columns, event.shiftKey);
    }
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, [rows, columns, session]);

  return <>
    <ScrollArea key={rows ? 'rows' : 'strip'} orientation={rows ? 'vertical' : 'horizontal'} className="size-full" viewportRef={box} viewportRole="group" aria-label="Photos in this shoot" viewportProps={{
      tabIndex: -1,
      onScroll: ({ currentTarget }) => setScroll(rows ? currentTarget.scrollTop : currentTarget.scrollLeft),
      onWheel: rows ? undefined : (event) => { if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY; },
    }}>
      <div className="relative" style={rows ? { height: layout.length } : { width: layout.length, height: room.height }}>
        {photos.slice(layout.first, layout.last).map((photo, offset) => <PhotoTile key={photo.id} photo={photo} active={photo.id === active} selected={chosen.has(photo.id)}
          style={{ ...place(layout.first + offset), width: layout.tileWidth, height: layout.tileHeight }} onClick={click} onOpen={open} onMenu={context} onFlag={flag} />)}
      </div>
    </ScrollArea>
    <PointContextMenu open={menu.open} position={menu.position} onClose={menu.close} label="Photo" entries={menu.open ? photoMenu(store, session) : []} />
  </>;
}
