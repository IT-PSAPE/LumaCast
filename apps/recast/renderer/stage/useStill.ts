import { useCallback, useEffect, useRef, useState } from 'react';
import { useNewestOnly } from './hooks';

const largestEdge = 4096;

/** Picture sizes go up in steps, so that resizing the window does not ask for a new one at every pixel. */
export function pictureEdge(longest: number, density: number): number {
  return Math.min(largestEdge, Math.max(256, Math.ceil((longest * density) / 512) * 512));
}

export interface Still {
  /** Undefined until the first answer, null when there is no picture. */
  source: string | null | undefined;
  show(at: number): void;
}

/** The picture of a file, or a still from a video. The one before stays until the next is here. */
export function useStill(id: string, longest: number, at?: number, wanted = true): Still {
  const [source, setSource] = useState<string | null>();
  const time = useRef(at);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const edge = longest > 0 ? pictureEdge(longest, window.devicePixelRatio || 1) : 0;
  const load = useNewestOnly(async (moment: number | undefined) => {
    const picture = await window.recast.picture(id, edge, moment).catch(() => null);
    if (alive.current) setSource((known) => picture ?? known ?? null);
  });
  useEffect(() => { if (wanted && edge) load(time.current); }, [wanted, edge, load]);
  const show = useCallback((moment: number) => {
    time.current = moment;
    if (wanted && edge) load(moment);
  }, [wanted, edge, load]);
  return { source, show };
}
