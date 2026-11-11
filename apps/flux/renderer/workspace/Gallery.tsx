import { Check, Heart, Images, Plus, Star, Trash2 } from "lucide-react";
import { cn, EmptyState, ReacstButton, Slider } from "@lumacast/ui";
import { useUi, useUiStore } from "../store/ui-store";
import { useApp } from "./app-context";

// Rating and favourite controls appear on hover, focus or selection. They stay
// in the tab order and the accessibility tree; an applied value is always visible.
const revealClasses =
  "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 group-data-[revealed]:opacity-100";

export function Gallery() {
  const ui = useUiStore();
  const { api, state, library, selection, actions, safe, busy } = useApp();
  const thumbSize = useUi((s) => s.thumbSize);
  const activeId = useUi((s) => s.activeId);
  const { photos, selected, selectedVisibleIds } = library;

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
            <ReacstButton size="sm" variant="primary" disabled={busy} onClick={() => safe(() => actions.requestImport())}>
              <Plus size={13} />
              Import photos
            </ReacstButton>
          </EmptyState.Action>
        )}
        <span className="muted small">JPEG · PNG · WebP · TIFF · RAW</span>
      </EmptyState.Root>
    );
  }

  return (
    <>
      <div
        className="gallery"
        onKeyDown={actions.onCollectionKeyDown}
        style={{ gridTemplateColumns: `repeat(auto-fill,minmax(${thumbSize}px,1fr))` }}
      >
        {photos.map((p) => (
          <div
            key={p.id}
            data-photo-id={p.id}
            className={`photo-tile group ${selected.has(p.id) ? "selected" : ""} ${p.id === activeId ? "focused" : ""}`}
            data-revealed={selected.has(p.id) || p.id === activeId ? "" : undefined}
          >
            <button
              className="photo-image"
              aria-label={`Select ${p.name}`}
              aria-pressed={selected.has(p.id)}
              onClick={(e) => selection.select(p.id, e)}
              onDoubleClick={(event) => {
                if (event.shiftKey || event.metaKey || event.ctrlKey) return;
                ui.set({ activeId: p.id, view: "editor" });
              }}
            >
              <img src={api.assetUrl(p.id, p.revision)} alt={p.name} loading="lazy" />
              {selected.has(p.id) && (
                <span className="selection-check">
                  <Check size={13} />
                </span>
              )}
              {p.missing && <span className="missing-label">Original missing</span>}
            </button>
            <div className="tile-info">
              <span title={`${p.name} · ${p.width} × ${p.height}`}>{p.name}</span>
              <ReacstButton.Icon
                size="xs"
                variant="ghost"
                aria-label={`Favorite ${p.name}`}
                pressed={p.favorite}
                disabled={busy}
                className={cn(revealClasses, p.favorite ? "text-brand opacity-100" : "text-tertiary")}
                onClick={() => safe(() => actions.updateMetadata([p], { favorite: !p.favorite }))}
              >
                <Heart size={14} fill={p.favorite ? "currentColor" : "none"} />
              </ReacstButton.Icon>
            </div>
            <div className="tile-bottom">
              <div className="flex gap-0.5">
                {[1, 2, 3, 4, 5].map((n) => (
                  <ReacstButton.Icon
                    key={n}
                    size="xs"
                    variant="ghost"
                    aria-label={`Rate ${p.name} ${n}`}
                    pressed={p.rating === n}
                    disabled={busy}
                    className={cn(revealClasses, "text-brand", p.rating > 0 && "opacity-100")}
                    onClick={() => safe(() => actions.updateMetadata([p], { rating: p.rating === n ? 0 : n }))}
                  >
                    <Star size={11} fill={p.rating >= n ? "currentColor" : "none"} />
                  </ReacstButton.Icon>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="gallery-footer">
        {library.selection.length > 0 && (
          <>
            <ReacstButton size="sm" variant="ghost" onClick={selection.selectAllVisible}>
              Select all
            </ReacstButton>
            <ReacstButton size="sm" variant="ghost" onClick={() => selection.persistSelection([], null)}>
              Clear selection
            </ReacstButton>
          </>
        )}
        {selectedVisibleIds.length > 0 && (
          <ReacstButton size="sm" variant="ghost" disabled={busy} onClick={() => void actions.removePhotosFromLibrary()}>
            <Trash2 size={13} />
            Remove from library
          </ReacstButton>
        )}
        <span className="spacer" />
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
