import { useEffect, useRef, useState } from 'react';
import { Label, Spinner, StatusDot, cn } from '@lumacast/ui';
import type { RemoteStudioView } from '@lumacast/stream-model';
import { MONITOR_LABELS, MONITOR_TONES } from '../shared/monitor-tones';
import type { RemoteStudioFrame } from './remote-studio-pictures';

/** Pictures come four times a second, so this many quiet milliseconds mean they stopped. */
const STALE_MS = 3000;

export type SubscribeToRemoteFrames = (listener: (frame: RemoteStudioFrame) => void) => () => void;

/** One of the host's monitors, as a small moving picture. It says so when the picture is no longer current. */
export function RemoteMonitor({ view, sceneName, subscribeToFrames }: {
  view: RemoteStudioView;
  sceneName: string;
  subscribeToFrames: SubscribeToRemoteFrames;
}) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [status, setStatus] = useState<'waiting' | 'live' | 'stale'>('waiting');

  useEffect(() => {
    let url: string | null = null;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeToFrames((frame) => {
      if (frame.view !== view || !imageRef.current) return;
      const previous = url;
      url = URL.createObjectURL(new Blob([frame.data as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }));
      imageRef.current.src = url;
      if (previous) URL.revokeObjectURL(previous);
      setStatus('live');
      clearTimeout(quiet);
      quiet = setTimeout(() => setStatus('stale'), STALE_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(quiet);
      if (url) URL.revokeObjectURL(url);
    };
  }, [subscribeToFrames, view]);

  const label = MONITOR_LABELS[view];
  return (
    <figure aria-label={sceneName ? `${label}, ${sceneName}` : label} className="flex min-w-0 flex-1 flex-col gap-1.5">
      <figcaption className="flex min-w-0 items-center gap-2">
        <span className="flex shrink-0 items-center gap-1"><StatusDot tone={MONITOR_TONES[view]} /><Label.sm tone="muted">{label.toUpperCase()}</Label.sm></span>
        <Label.sm tone="secondary" className="ml-auto" title={sceneName}>{sceneName}</Label.sm>
      </figcaption>
      <div className="relative aspect-video w-full overflow-hidden bg-black">
        <img ref={imageRef} alt="" className={cn('size-full object-contain', status === 'waiting' && 'invisible', status === 'stale' && 'opacity-40')} />
        {status !== 'live' && (
          <div className="absolute inset-0 grid place-items-center" role="status">
            {status === 'waiting' ? <Spinner label={`Waiting for the ${label} picture`} /> : <Label.sm className="text-white">Picture paused</Label.sm>}
          </div>
        )}
      </div>
    </figure>
  );
}
