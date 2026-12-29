import type { MediaAsset } from '@lumacast/composition';
import { useProjectContent } from '../contexts/use-project-content';
import { buildMediaProxyBySource } from '../utils/media-residency';

interface ProxyMap {
  assets: readonly MediaAsset[];
  bySource: ReadonlyMap<string, string>;
}

let latest: ProxyMap | null = null;

function sameEntries(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
  if (left.size !== right.size) return false;
  for (const [src, thumbnail] of left) if (right.get(src) !== thumbnail) return false;
  return true;
}

/** Every tile on screen asks for this map, so they share one. It stays the same object until a source or a thumbnail changes. */
export function mediaProxyMapOf(assets: readonly MediaAsset[]): ReadonlyMap<string, string> {
  if (latest?.assets === assets) return latest.bySource;
  const built = buildMediaProxyBySource(assets);
  latest = { assets, bySource: latest && sameEntries(latest.bySource, built) ? latest.bySource : built };
  return latest.bySource;
}

export function useMediaProxyMap(): ReadonlyMap<string, string> {
  return mediaProxyMapOf(useProjectContent().mediaAssets);
}
