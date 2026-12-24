import { useSyncExternalStore } from 'react';

function useMedia(query: string): boolean {
  return useSyncExternalStore((changed) => {
    const media = window.matchMedia(query);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, () => window.matchMedia(query).matches);
}

/** Room for the full bar. Below it, words and Crop All move out of the row. */
export function useWideBar(): boolean { return useMedia('(min-width: 1100px)'); }
/** Room for one line of export status and four columns of options. */
export function useWideWindow(): boolean { return useMedia('(min-width: 900px)'); }
