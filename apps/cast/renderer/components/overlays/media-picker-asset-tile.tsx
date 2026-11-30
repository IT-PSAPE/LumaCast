import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import { Label, Tile } from '@lumacast/ui';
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
      <Tile.Media aspect={String(asset.type === 'audio' ? 1 : (asset.width && asset.height ? asset.width / asset.height : 1))}>
        <MediaThumbnail asset={asset} />
      </Tile.Media>
      <Tile.Caption>
        <MediaAssetIcon asset={asset} className="size-icon-xs shrink-0 text-tertiary" />
        <Label.xs>{asset.name}</Label.xs>
      </Tile.Caption>
    </Tile>
  );
}
