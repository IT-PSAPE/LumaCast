import type { MediaAsset, MediaAssetType } from '@lumacast/composition';
import { FilmStrip, Image, Microphone } from '@phosphor-icons/react';
import { cn } from '@lumacast/ui';

// ─── Media Asset Icon ────────────────────────────────

interface MediaAssetIconProps {
  asset: Pick<MediaAsset, 'type'> | MediaAssetType;
  className?: string;
}

export function MediaAssetIcon({ asset, className }: MediaAssetIconProps) {
  const type = typeof asset === 'string' ? asset : asset.type;
  const iconClassName = cn('size-icon-sm', className);

  if (type === 'image') {
    return <Image className={iconClassName} />;
  }

  if (type === 'audio') {
    return <Microphone className={iconClassName} />;
  }

  return <FilmStrip className={iconClassName} />;
}

// ─── Content Item Icon ───────────────────────────────

export { ItemIcon } from './item-icon';
