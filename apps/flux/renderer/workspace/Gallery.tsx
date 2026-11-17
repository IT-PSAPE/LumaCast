import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { Check, Heart, ImageOff, Images, Plus, Trash2 } from "lucide-react";
import { Button, cn, EmptyState, Rating, ScrollArea, Slider, Tile, Field } from "@lumacast/ui";
import { useUi, useUiStore } from "../store/ui-store";
import { useApp } from "./app-context";
import { gridWindow, useViewportMetrics } from "./virtual-window";

// Rating and favourite controls appear on hover, focus or selection. An applied
// value is always visible. They are not tab stops (that would be three per
// tile): the grid is one tab stop with arrow-key navigation, F and 0-5 set the
// favourite and rating, and the pointer works as before.
const revealClasses =
  "opacity-0 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 group-data-[selected]/tile:opacity-100";

const TILE_ASPECT = 1.4;
const SCROLL_BUCKET_PX = 96;
const DEFAULT_GEOMETRY = { gap: 12, padding: 12, extra: 30 };

export function Gallery() {
  const ui = useUiStore();
  const { api, state, library, selection, actions, safe, busy } = useApp();
  const thumbSize = useUi((s) => s.thumbSize);
  const activeId = useUi((s) => s.activeId);
  const { photos, selected, selectedVisibleIds } = library;

  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const metrics = useViewportMetrics(viewport, SCROLL_BUCKET_PX);
  const [geometry, setGeometry] = useState(DEFAULT_GEOMETRY);
  const windowed = gridWindow({
    count: photos.length,
    width: metrics.width,
    height: metrics.height,
    scrollTop: metrics.scrollTop,
    minTile: thumbSize,
    aspect: TILE_ASPECT,
    ...geometry,
  });
  const rovingId = photos.some((p) => p.id === activeId) ? activeId : photos[0]?.id;

  // The real gap, padding and caption height come from the DOM so the spacer
  // rows stand in for exactly the space the unrendered rows would occupy.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const style = getComputedStyle(grid);
    const tile = grid.querySelector<HTMLElement>("[data-photo-id] > div");
    const rect = tile?.getBoundingClientRect();
    const next = {
      gap: parseFloat(style.columnGap) || DEFAULT_GEOMETRY.gap,
      padding: parseFloat(style.paddingLeft) || DEFAULT_GEOMETRY.padding,
      extra: rect && rect.width > 0 ? rect.height - (rect.width - 2) / TILE_ASPECT : DEFAULT_GEOMETRY.extra,
    };
    setGeometry((previous) =>
      Math.abs(previous.gap - next.gap) < 0.05 &&
      Math.abs(previous.padding - next.padding) < 0.05 &&
      Math.abs(previous.extra - next.extra) < 0.05
        ? previous
        : next,
    );
  }, [metrics.width, thumbSize, photos.length]);

  // Focus follows the active photo while the grid has focus. A tile outside the
  // rendered window is scrolled into the window first, then focused once mounted.
  const gridHasFocus = useRef(false);
  const pendingFocus = useRef<string | null>(null);
  const focusTile = useCallback(
    (id: string) => {
      const index = photos.findIndex((p) => p.id === id);
      if (index < 0) return;
      pendingFocus.current = id;
      if (viewport && windowed.rowHeight > 0) {
        const top = geometry.padding + Math.floor(index / windowed.cols) * windowed.rowHeight;
        const bottom = top + windowed.tileHeight;
        if (top < viewport.scrollTop) viewport.scrollTop = top - geometry.padding;
        else if (bottom > viewport.scrollTop + viewport.clientHeight)
          viewport.scrollTop = bottom + geometry.padding - viewport.clientHeight;
      }
    },
    [photos, viewport, windowed.rowHeight, windowed.cols, windowed.tileHeight, geometry.padding],
  );
  useEffect(() => {
    if (activeId && gridHasFocus.current) focusTile(activeId);
    // Only a change of the active photo moves focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);
  // A request from outside the grid (an import, a restore) to show and focus one photo, once it is listed.
  const focusPhotoId = useUi((s) => s.focusPhotoId);
  useEffect(() => {
    if (!focusPhotoId || !photos.some((p) => p.id === focusPhotoId)) return;
    focusTile(focusPhotoId);
    ui.set({ focusPhotoId: null });
  }, [focusPhotoId, photos, focusTile, ui]);
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    const target = gridRef.current?.querySelector<HTMLElement>(`[data-photo-id="${CSS.escape(id)}"] button`);
    if (target) {
      pendingFocus.current = null;
      target.focus({ preventScroll: true });
    }
  });

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const tile = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-photo-id]") : null;
    const onSurface = tile !== null && event.target === tile.querySelector("button");
    if (onSurface && !event.defaultPrevented && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const index = photos.findIndex((p) => p.id === tile.dataset.photoId);
      const page = Math.max(1, Math.floor(metrics.height / Math.max(1, windowed.rowHeight))) * windowed.cols;
      const target =
        event.key === "ArrowDown" ? index + windowed.cols
        : event.key === "ArrowUp" ? index - windowed.cols
        : event.key === "PageDown" ? index + page
        : event.key === "PageUp" ? index - page
        : event.key === "Home" ? 0
        : event.key === "End" ? photos.length - 1
        : null;
      if (target !== null && index >= 0) {
        event.preventDefault();
        const next = photos[Math.max(0, Math.min(photos.length - 1, target))];
        if (next && next.id !== photos[index]!.id) {
          selection.select(next.id, event);
          focusTile(next.id);
        }
        return;
      }
      // Enter opens the photo in the editor (Space still toggles selection).
      if (event.key === "Enter" && !event.shiftKey && index >= 0) {
        event.preventDefault();
        ui.set({ activeId: photos[index]!.id, view: "editor" });
        return;
      }
    }
    actions.onCollectionKeyDown(event);
  };
  const onGridFocus = () => {
    gridHasFocus.current = true;
  };
  const onGridBlur = (event: FocusEvent<HTMLDivElement>) => {
    gridHasFocus.current = event.currentTarget.contains(event.relatedTarget as Node | null);
  };

  if (!photos.length) {
    return (
      <EmptyState.Root className="p-9">
        <EmptyState.Icon>
          <Images size={42} strokeWidth={1} />
        </EmptyState.Icon>
        <EmptyState.Title className="max-w-none text-sm text-primary">
          {state.photos.length ? "No matching photos" : "A little room for your photos."}
        </EmptyState.Title>
        <EmptyState.Description className="max-w-none">
          {state.photos.length ? "Try another search or folder." : "Import photos or drop a folder here to start editing."}
        </EmptyState.Description>
        {!state.photos.length && (
          <EmptyState.Action className="my-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => safe(() => actions.requestImport())}>
              <Plus size={13} />
              Import photos
            </Button>
          </EmptyState.Action>
        )}
        <span className="text-tertiary label-xs">JPEG · PNG · WebP · TIFF · RAW</span>
      </EmptyState.Root>
    );
  }

  return (
    <>
      <ScrollArea
        className="flex-1"
        aria-label="Photos"
        viewportRef={setViewport}
        viewportClassName="[&>div]:min-h-full"
      >
        <div
          ref={gridRef}
          role="group"
          aria-label="Photo grid"
          className="grid content-start gap-3 p-3 max-[1200px]:gap-2"
          onFocus={onGridFocus}
          onBlur={onGridBlur}
          style={{
            gridTemplateColumns:
              windowed.rowHeight > 0
                ? `repeat(${windowed.cols},minmax(0,1fr))`
                : `repeat(auto-fill,minmax(${thumbSize}px,1fr))`,
            paddingTop: geometry.padding + windowed.padTop,
            paddingBottom: geometry.padding + windowed.padBottom,
          }}
        >
          {photos.slice(windowed.start, windowed.end).map((p) => (
            <div
              key={p.id}
              data-photo-id={p.id}
              data-active={p.id === activeId ? "" : undefined}
              className="photo-tile min-w-0"
              // role="presentation": delegation only. The tile button inside is the keyboard control
              // (arrows, Enter opens the editor); double-click is its pointer shortcut.
              role="presentation"
              onKeyDown={onGridKeyDown}
              onDoubleClick={(event) => {
                if (event.shiftKey || event.metaKey || event.ctrlKey) return;
                ui.set({ activeId: p.id, view: "editor" });
              }}
            >
              <Tile
                selected={selected.has(p.id)}
                aria-label={`Select ${p.name}`}
                tabIndex={p.id === rovingId ? 0 : -1}
                className={p.id === activeId ? "ring-2 ring-brand" : undefined}
                onClick={(event) => selection.select(p.id, event)}
              >
                <Tile.Media aspect={String(TILE_ASPECT)} className="bg-black">
                  {p.missing ? (
                    <span className="flex size-full items-center justify-center text-tertiary" aria-hidden="true">
                      <ImageOff size={28} strokeWidth={1.25} />
                    </span>
                  ) : (
                    // The tile button carries the name; a broken image must not paint its alt text over the badges.
                    <img
                      src={api.assetUrl(p.id, p.revision)}
                      alt=""
                      loading="lazy"
                      className="size-full object-contain p-2"
                    />
                  )}
                  {p.missing && (
                    <span className="absolute bottom-1 left-1 rounded-control bg-error-soft px-1.5 py-1 text-primary label-xs">
                      Original missing
                    </span>
                  )}
                </Tile.Media>
                <Tile.Caption>
                  <span title={`${p.name} · ${p.width} × ${p.height}`}>{p.name}</span>
                </Tile.Caption>
                {selected.has(p.id) && (
                  <Tile.Overlay className="left-1.5 top-1.5 pointer-events-none">
                    <span className="flex size-5 items-center justify-center rounded-control bg-brand-solid text-on-solid">
                      <Check size={13} />
                    </span>
                  </Tile.Overlay>
                )}
                <Tile.Overlay className="right-1 top-1">
                  <Button.Icon
                    variant="ghost"
                    size="sm"
                    label={`Favorite ${p.name}`}
                    tabIndex={-1}
                    pressed={p.favorite}
                    disabled={busy}
                    className={cn(revealClasses, p.favorite ? "text-brand opacity-100" : "text-tertiary")}
                    onClick={() => safe(() => actions.updateMetadata([p], { favorite: !p.favorite }))}
                  >
                    <Heart size={14} fill={p.favorite ? "currentColor" : "none"} />
                  </Button.Icon>
                </Tile.Overlay>
                <Tile.Overlay className="bottom-8 right-1">
                  <Rating
                    size="sm"
                    tabbable={false}
                    label={`Rating for ${p.name}`}
                    value={p.rating}
                    disabled={busy}
                    className={cn(revealClasses, p.rating > 0 && "opacity-100")}
                    onValueChange={(rating) => safe(() => actions.updateMetadata([p], { rating }))}
                  />
                </Tile.Overlay>
              </Tile>
            </div>
          ))}
        </div>
      </ScrollArea>
      <div className="flex h-8 shrink-0 items-center gap-1 border-t border-primary px-4 max-[1200px]:px-2">
        {library.selection.length > 0 && (
          <>
            <Button size="sm" variant="ghost" onClick={selection.selectAllVisible}>
              Select all
            </Button>
            <Button size="sm" variant="ghost" onClick={() => selection.persistSelection([], null)}>
              Clear selection
            </Button>
          </>
        )}
        {selectedVisibleIds.length > 0 && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void actions.removePhotosFromLibrary()}>
            <Trash2 size={13} />
            Remove from library
          </Button>
        )}
        <span className="flex-1" />
        <Field labelPlacement="inline">
          <Field.Label>Thumbnail size</Field.Label>
          <Slider
            className="w-40"
            size="sm"
            min={140}
            max={280}
            value={thumbSize}
            onValueChange={(value) => ui.set({ thumbSize: value })}
          />
        </Field>
      </div>
    </>
  );
}
