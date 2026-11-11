import { memo, type KeyboardEvent, type MouseEvent } from "react";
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
  assetUrl: PhotoFilmstripProps["assetUrl"];
};

const PhotoFilmstripRow = memo(function PhotoFilmstripRow({
  id,
  name,
  revision,
  active,
  selected,
  onSelect,
  assetUrl,
}: PhotoFilmstripRowProps) {
  return (
    <div data-photo-id={id} data-active={active ? "" : undefined} title={name} className="w-[70px] shrink-0">
      <Tile
        selected={selected}
        aria-label={name}
        className={active ? "ring-2 ring-brand" : undefined}
        onClick={(event) => onSelect(id, event)}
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
  return (
    <ScrollArea orientation="horizontal" className="h-[72px] shrink-0 border-t border-primary">
      <div
        role="group"
        aria-label="Filmstrip"
        className="filmstrip flex h-[70px] items-center gap-1 p-2"
        onKeyDown={onKeyDown}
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
            assetUrl={assetUrl}
          />
        ))}
      </div>
    </ScrollArea>
  );
});
