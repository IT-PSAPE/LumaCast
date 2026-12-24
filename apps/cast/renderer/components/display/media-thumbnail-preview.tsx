import { FilmStrip, Warning } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import type { MediaAsset } from '@lumacast/composition';
import { useBinScrollRoot } from '@renderer/components/layout/bin-shell';
import { useMediaDerivative } from '../../hooks/use-media-derivative';
import { MediaAssetIcon } from './entity-icon';

type ThumbnailSurface = 'asset-bin' | 'overlay-picker';

export function MediaThumbnailPreview({ asset, surface }: { asset: MediaAsset; surface: ThumbnailSurface }) {
  const [visible, setVisible] = useState(false);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const scrollRootRef = useBinScrollRoot();
  const { asset: resolvedAsset, displaySrc, status } = useMediaDerivative(asset, visible);
  const isAssetBin = surface === 'asset-bin';
  const showMissingSource = status === 'missing' || (brokenSrc !== null && brokenSrc === displaySrc);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const mountObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      { root: scrollRootRef?.current ?? null, rootMargin: '240px' },
    );
    const releaseObserver = new IntersectionObserver(
      (entries) => {
        if (entries.every((entry) => !entry.isIntersecting)) setVisible(false);
      },
      { root: scrollRootRef?.current ?? null, rootMargin: '1200px' },
    );

    mountObserver.observe(host);
    releaseObserver.observe(host);

    return () => {
      mountObserver.disconnect();
      releaseObserver.disconnect();
    };
  }, [scrollRootRef]);

  useEffect(() => {
    if (brokenSrc !== null && brokenSrc !== displaySrc) {
      setBrokenSrc(null);
    }
  }, [displaySrc, brokenSrc]);

  // Presses go to the tile: the browser drops a click when the element pressed is replaced before the release.
  return (
    <div ref={hostRef} className={`pointer-events-none ${isAssetBin ? 'absolute inset-0' : 'block h-full w-full'}`}>
      {showMissingSource && (
        <div
          className={[
            'flex flex-col items-center justify-center gap-1 border border-error-border bg-error-soft text-error',
            isAssetBin ? 'absolute inset-0 z-10' : 'h-full w-full',
          ].join(' ')}
        >
          <Warning className="size-icon-md" />
          <span className="px-2 text-center text-annotation uppercase">Missing media</span>
        </div>
      )}
      {!showMissingSource && displaySrc && (
        <img
          src={displaySrc}
          alt={resolvedAsset.name}
          loading="lazy"
          draggable={false}
          crossOrigin="anonymous"
          onError={() => setBrokenSrc(displaySrc)}
          className={isAssetBin
            ? `absolute inset-0 h-full w-full object-contain${resolvedAsset.type === 'video' ? ' bg-black' : ''}`
            : `block h-full w-full ${resolvedAsset.type === 'video' ? 'object-contain bg-black' : 'object-cover'}`}
        />
      )}
      {!showMissingSource && !displaySrc && (resolvedAsset.type === 'video' || resolvedAsset.type === 'image') && (
        isAssetBin ? (
          <div className="absolute inset-0 flex items-center justify-center bg-secondary text-tertiary">
            <MediaAssetIcon
              asset={resolvedAsset}
              className={status === 'generating' || status === 'uploading' ? 'size-icon-lg animate-pulse' : 'size-icon-lg'}
            />
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-secondary text-tertiary">
            <FilmStrip className={status === 'generating' || status === 'uploading' ? 'size-icon-lg animate-pulse' : 'size-icon-lg'} />
          </div>
        )
      )}
      {!showMissingSource && !displaySrc && resolvedAsset.type !== 'video' && resolvedAsset.type !== 'image' && (
        <div className={isAssetBin ? 'absolute inset-0 flex items-center justify-center' : 'flex h-full w-full items-center justify-center'}>
          <span className="text-annotation uppercase text-tertiary">
            {resolvedAsset.type}
          </span>
        </div>
      )}
    </div>
  );
}
