import { useEffect, useState } from 'react';
import { getImageCacheStats, subscribeImageCacheStats, warmImage, type WarmImageHandle } from './image-cache';

/** Loads pictures ahead of use, in order, one at a time, and only while no other picture is loading. */
function createImageStandby() {
  const handles = new Map<string, WarmImageHandle>();
  let wanted: readonly string[] = [];
  let isLoading = false;

  // Warming a picture changes the stats, which calls this again.
  function loadNext() {
    if (isLoading) return;
    isLoading = true;
    for (const src of wanted) {
      if (handles.has(src)) continue;
      if (getImageCacheStats().loadingCount > 0) break;
      handles.set(src, warmImage(src, { tier: 'T3' }));
    }
    isLoading = false;
  }

  return {
    start: () => subscribeImageCacheStats(loadNext),
    update(sources: readonly string[]) {
      wanted = sources;
      const kept = new Set(sources);
      for (const [src, handle] of handles) {
        // One that lost its room to a slide gets another try with the next change.
        if (kept.has(src) && handle.getStatus() !== 'evicted') continue;
        handles.delete(src);
        handle.release();
      }
      loadNext();
    },
  };
}

/** Keeps these pictures decoded for later. Pictures a slide needs take their room first. */
export function useImageStandby(sources: readonly string[]): void {
  const [standby] = useState(createImageStandby);
  useEffect(() => {
    const stop = standby.start();
    return () => {
      stop();
      standby.update([]);
    };
  }, [standby]);

  const key = sources.join('\n');
  useEffect(() => {
    standby.update(key ? key.split('\n') : []);
  }, [key, standby]);
}
