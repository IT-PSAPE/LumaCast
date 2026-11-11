import { useRef } from "react";
import { Check, Heart, Images, Plus, Trash2 } from "lucide-react";
import { Button, cn, EmptyState, Rating, ScrollArea, Slider, Tile, Toggle } from "@lumacast/ui";
import { useUi, useUiStore } from "../store/ui-store";
import { useApp } from "./app-context";

// Rating and favourite controls appear on hover, focus or selection. They stay
// in the tab order and the accessibility tree; an applied value is always visible.
const revealClasses =
  "opacity-0 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 group-data-[selected]/tile:opacity-100";

export function Gallery() {
  const ui = useUiStore();
  const { api, state, library, selection, actions, safe, busy } = useApp();
  const thumbSize = useUi((s) => s.thumbSize);
  const activeId = useUi((s) => s.activeId);
  const { photos, selected, selectedVisibleIds } = library;
  // Tile reports a bare click; selection needs the modifier keys, so the
  // wrapper records them in the capture phase, before the Tile button's click.
  const modifiers = useRef({ shiftKey: false, metaKey: false, ctrlKey: false });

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
      <ScrollArea className="flex-1" aria-label="Photos" viewportClassName="[&>div]:min-h-full">
        <div
          role="group"
          aria-label="Photo grid"
          className="grid content-start gap-3 p-3 max-[1200px]:gap-2"
          onKeyDown={actions.onCollectionKeyDown}
          style={{ gridTemplateColumns: `repeat(auto-fill,minmax(${thumbSize}px,1fr))` }}
        >
          {photos.map((p) => (
            <div
              key={p.id}
              data-photo-id={p.id}
              data-active={p.id === activeId ? "" : undefined}
              className="photo-tile min-w-0"
              onClickCapture={(e) => {
                modifiers.current = { shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey };
              }}
              onDoubleClick={(event) => {
                if (event.shiftKey || event.metaKey || event.ctrlKey) return;
                ui.set({ activeId: p.id, view: "editor" });
              }}
            >
              <Tile
                selected={selected.has(p.id)}
                aria-label={`Select ${p.name}`}
                className={p.id === activeId ? "ring-2 ring-brand" : undefined}
                onClick={() => selection.select(p.id, modifiers.current)}
              >
                <Tile.Media aspect="1.4" className="bg-black">
                  <img
                    src={api.assetUrl(p.id, p.revision)}
                    alt={p.name}
                    loading="lazy"
                    className="size-full object-contain p-2"
                  />
                  {p.missing && (
                    <span className="absolute bottom-1 left-1 rounded-control bg-error/20 px-1.5 py-1 text-primary label-xs">
                      Original missing
                    </span>
                  )}
                </Tile.Media>
                <Tile.Caption>
                  <span title={`${p.name} · ${p.width} × ${p.height}`}>{p.name}</span>
                </Tile.Caption>
                {selected.has(p.id) && (
                  <Tile.Overlay className="left-1.5 top-1.5 pointer-events-none">
                    <span className="flex size-5 items-center justify-center rounded-control bg-brand text-black">
                      <Check size={13} />
                    </span>
                  </Tile.Overlay>
                )}
                <Tile.Overlay className="right-1 top-1">
                  <Toggle
                    size="sm"
                    aria-label={`Favorite ${p.name}`}
                    pressed={p.favorite}
                    disabled={busy}
                    className={cn(revealClasses, p.favorite ? "text-brand opacity-100" : "text-tertiary")}
                    onPressedChange={(favorite) => safe(() => actions.updateMetadata([p], { favorite }))}
                  >
                    <Heart size={14} fill={p.favorite ? "currentColor" : "none"} />
                  </Toggle>
                </Tile.Overlay>
                <Tile.Overlay className="bottom-8 right-1">
                  <Rating
                    size="sm"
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
        <Slider
          className="w-40"
          size="sm"
          label="Thumbnail size"
          labelPlacement="inline"
          min={140}
          max={280}
          value={thumbSize}
          onValueChange={(value) => ui.set({ thumbSize: value })}
        />
      </div>
    </>
  );
}
