import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import { Tile } from '@lumacast/ui';
import { MediaAssetIcon } from '../display/entity-icon';
import { MediaThumbnail } from './media-thumbnail';

export function MediaPickerAssetTile({
  asset,
  isSelected,
  onToggle,
}: {
  asset: MediaAsset;
  isSelected: boolean;
  onToggle: (id: Id) => void;
}) {
  // A Tile reports selection as `aria-pressed` on its single button.
  return (
    <Tile selected={isSelected} onClick={() => onToggle(asset.id)} aria-label={asset.name}>
      <Tile.Media aspect={String(asset.type === 'audio' ? 1 : (asset.width && asset.height ? asset.width / asset.height : 1))} className="grid place-items-center bg-primary">
        <MediaThumbnail asset={asset} />
      </Tile.Media>
      <Tile.Caption className="flex items-center gap-1.5 px-1.5 py-1">
        <MediaAssetIcon asset={asset} size={12} strokeWidth={1.75} className="shrink-0 text-tertiary" />
        <span className="truncate">{asset.name}</span>
      </Tile.Caption>
    </Tile>
  );
}
