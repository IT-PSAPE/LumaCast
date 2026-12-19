import type { MediaAsset } from '@lumacast/composition';
import { MediaThumbnailPreview } from '../../../components/display/media-thumbnail-preview';

export function MediaThumbnail({ asset }: { asset: MediaAsset }) {
  return <MediaThumbnailPreview asset={asset} surface="asset-bin" />;
}
