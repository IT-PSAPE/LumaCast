import { memo, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { ScrollArea, Tile } from "@lumacast/ui";
import type { Photo } from "@lumacast/photo-model";

type SelectEvent = Pick<MouseEvent<HTMLElement>, "shiftKey" | "metaKey" | "ctrlKey">;

type PhotoFilmstripProps = {
  photos: Photo[];
  selected: ReadonlySet<string>;
  activeId?: string;
  onSelect: (photoId: string, event: SelectEvent) => void;
  assetUrl: (photoId: string, revision: number) => string;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
};

type PhotoFilmstripRowProps = {
  id: string;
  name: string;
  revision: number;
  active: boolean;
  selected: boolean;
  onSelect: PhotoFilmstripProps["onSelect"];
  modifiers: { current: SelectEvent };
  assetUrl: PhotoFilmstripProps["assetUrl"];
};

const PhotoFilmstripRow = memo(function PhotoFilmstripRow({
  id,
  name,
  revision,
  active,
  selected,
  onSelect,
  modifiers,
  assetUrl,
}: PhotoFilmstripRowProps) {
  return (
    <div data-photo-id={id} data-active={active ? "" : undefined} title={name} className="w-[70px] shrink-0">
      <Tile
        selected={selected}
        aria-label={name}
        className={active ? "ring-2 ring-brand" : undefined}
        onClick={() => onSelect(id, modifiers.current)}
      >
        <Tile.Media aspect="70 / 54" className="bg-black">
          <img src={assetUrl(id, revision)} alt={name} loading="lazy" className="size-full object-contain p-1" />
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
  // Tile reports a bare click; selection needs the modifier keys, so the
  // strip records them in the capture phase, before the Tile button's click.
  const modifiers = useRef<SelectEvent>({ shiftKey: false, metaKey: false, ctrlKey: false });
  return (
    <ScrollArea orientation="horizontal" className="h-[72px] shrink-0 border-t border-primary">
      <div
        role="group"
        aria-label="Filmstrip"
        className="filmstrip flex h-[70px] items-center gap-1 p-2"
        onKeyDown={onKeyDown}
        onClickCapture={(e) => {
          modifiers.current = { shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey };
        }}
      >
        {photos.map((photo) => (
          <PhotoFilmstripRow
            key={photo.id}
            id={photo.id}
            name={photo.name}
            revision={photo.revision}
            active={photo.id === activeId}
            selected={selected.has(photo.id)}
            onSelect={onSelect}
            modifiers={modifiers}
            assetUrl={assetUrl}
          />
        ))}
      </div>
    </ScrollArea>
  );
});
