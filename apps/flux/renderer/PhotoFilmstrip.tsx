import { memo, useEffect, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ScrollArea, Tile } from "@lumacast/ui";
import type { Photo } from "@lumacast/photo-model";
import { stripWindow, useViewportMetrics } from "./workspace/virtual-window";

type SelectEvent = Pick<MouseEvent<HTMLElement>, "shiftKey" | "metaKey" | "ctrlKey">;

type PhotoFilmstripProps = {
  photos: Photo[];
  selected: ReadonlySet<string>;
  activeId?: string;
  onSelect: (photoId: string, event: SelectEvent) => void;
  assetUrl: (photoId: string, revision: number) => string;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
};

// Item width (w-[70px]), gap (gap-1) and padding (p-2) of the strip, in px.
const ITEM_SIZE = 70;
const ITEM_GAP = 4;
const STRIP_PADDING = 8;

type PhotoFilmstripRowProps = {
  id: string;
  name: string;
  revision: number;
  active: boolean;
  tabbable: boolean;
  selected: boolean;
  onSelect: PhotoFilmstripProps["onSelect"];
  assetUrl: PhotoFilmstripProps["assetUrl"];
  onKeyDown: PhotoFilmstripProps["onKeyDown"];
};

const PhotoFilmstripRow = memo(function PhotoFilmstripRow({
  id,
  name,
  revision,
  active,
  tabbable,
  selected,
  onSelect,
  assetUrl,
  onKeyDown,
}: PhotoFilmstripRowProps) {
  return (
    // role="presentation": key delegation for the tile button inside, which is the keyboard control.
    <div role="presentation" data-photo-id={id} data-active={active ? "" : undefined} title={name} className="w-[70px] shrink-0" onKeyDown={onKeyDown}>
      <Tile
        selected={selected}
        aria-label={name}
        tabIndex={tabbable ? 0 : -1}
        className={active ? "ring-2 ring-brand" : undefined}
        onClick={(event) => onSelect(id, event)}
      >
        <Tile.Media aspect="70 / 54" className="bg-black">
          <img src={assetUrl(id, revision)} alt="" loading="lazy" className="size-full object-contain p-1" />
        </Tile.Media>
      </Tile>
    </div>
  );
});

export const PhotoFilmstrip = memo(function PhotoFilmstrip({
  photos,
  selected,
  activeId,
  onSelect,
  assetUrl,
  onKeyDown,
}: PhotoFilmstripProps) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const metrics = useViewportMetrics(viewport, ITEM_SIZE + ITEM_GAP);
  const activeIndex = photos.findIndex((photo) => photo.id === activeId);
  // Only the photos near the viewport are mounted; the active one is kept in view.
  useEffect(() => {
    if (!viewport || activeIndex < 0) return;
    const left = STRIP_PADDING + activeIndex * (ITEM_SIZE + ITEM_GAP);
    const right = left + ITEM_SIZE;
    if (left < viewport.scrollLeft) viewport.scrollLeft = left - STRIP_PADDING;
    else if (right > viewport.scrollLeft + viewport.clientWidth)
      viewport.scrollLeft = right + STRIP_PADDING - viewport.clientWidth;
  }, [viewport, activeIndex]);
  const visible = stripWindow({
    count: photos.length,
    width: metrics.width,
    scrollLeft: metrics.scrollLeft,
    itemSize: ITEM_SIZE,
    gap: ITEM_GAP,
    padding: STRIP_PADDING,
  });
  // The active photo (else the first) is the strip's one tab stop.
  const tabStopId = activeIndex >= 0 ? activeId : photos[0]?.id;
  const rendered = photos.slice(visible.start, visible.end);
  return (
    <ScrollArea orientation="horizontal" viewportRef={setViewport} className="h-[72px] shrink-0 border-t border-primary">
      <div
        role="group"
        aria-label="Filmstrip"
        className="filmstrip flex h-[70px] items-center gap-1 p-2"
      >
        {visible.padStart > 0 && <div aria-hidden="true" className="shrink-0" style={{ width: visible.padStart - ITEM_GAP }} />}
        {rendered.map((photo) => (
          <PhotoFilmstripRow
            key={photo.id}
            id={photo.id}
            name={photo.name}
            revision={photo.revision}
            active={photo.id === activeId}
            tabbable={photo.id === tabStopId}
            selected={selected.has(photo.id)}
            onSelect={onSelect}
            assetUrl={assetUrl}
            onKeyDown={onKeyDown}
          />
        ))}
        {visible.padEnd > 0 && <div aria-hidden="true" className="shrink-0" style={{ width: visible.padEnd - ITEM_GAP }} />}
      </div>
    </ScrollArea>
  );
});
