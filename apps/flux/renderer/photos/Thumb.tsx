import type { Photo } from '@lumacast/photo-model';
import { cn } from '@lumacast/ui';
import { ImageBroken } from '@phosphor-icons/react';
import { useEffect, useState, type CSSProperties } from 'react';
import { thumbnail } from '../state/view';

const HELD = 400;
/** A picture that is ready comes sooner than this. Otherwise an earlier one is asked for too. */
const ASK_AFTER_MS = 80;
/** The last picture each photo had. While an image is held here, the browser does not let go of its bytes. */
const held = new Map<string, HTMLImageElement>();
function hold(id: string, source: string) {
  const before = held.get(id);
  held.delete(id);
  held.set(id, before?.getAttribute('src') === source ? before : Object.assign(new Image(), { src: source }));
  if (held.size > HELD) held.delete(held.keys().next().value!);
}

/**
 * A photo's small picture. Until the one with the newest edits is there, the last one stands in; not with `exact`,
 * where it would have to fit another crop. One that cannot be made just now is asked for again.
 */
export function Thumb({ photo, exact = false, className, style }: { photo: Photo; exact?: boolean; className?: string; style?: CSSProperties }) {
  const source = thumbnail(photo);
  const [failed, setFailed] = useState({ source, times: 0 });
  const [waiting, setWaiting] = useState(false);
  /** This image element has shown a picture, and keeps it until it has the next. */
  const [shows, setShows] = useState(false);
  const times = failed.source === source ? failed.times : 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setWaiting(false), Math.min(10_000, 500 * 2 ** times));
    return () => window.clearTimeout(timer);
  }, [waiting, times]);
  const [slow, setSlow] = useState(false);
  /** An earlier picture that turned out not to be there. */
  const [none, setNone] = useState<string | null>(null);
  const alone = !shows && !exact;
  useEffect(() => {
    if (!alone) return;
    const timer = window.setTimeout(() => setSlow(true), ASK_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [alone]);
  const onDisk = slow ? window.lumaflux.lastThumbnailUrl(photo.id, photo.revision) : null;
  const last = held.get(photo.id)?.getAttribute('src') ?? (onDisk === none ? null : onDisk);
  const standIn = alone && last !== source ? last : null;
  return (
    <>
      {standIn ? <img alt="" draggable={false} src={standIn} className={cn(className)} style={style} onError={() => {
            // Without the one held here, one on disk is asked for.
            held.delete(photo.id);
            setNone(standIn);
          }} /> : null}
      {waiting && times ? null : (
        <img
          key={times}
          alt=""
          draggable={false}
          decoding={last ? 'sync' : 'async'}
          src={source}
          className={standIn ? 'hidden' : cn(className)}
          style={style}
          onLoad={() => {
            hold(photo.id, source);
            setShows(true);
          }}
          onError={() => {
            setFailed({ source, times: times + 1 });
            setWaiting(true);
            setShows(false);
          }}
        />
      )}
      {times > 1 && !shows && !standIn && !exact ? (
        <span className="absolute inset-0 flex items-center justify-center text-tertiary">
          <ImageBroken aria-hidden="true" className="size-icon-md" />
        </span>
      ) : null}
    </>
  );
}
