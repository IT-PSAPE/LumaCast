import type { Photo } from '@lumacast/photo-model';
import { cn } from '@lumacast/ui';
import { useEffect, useState, type CSSProperties } from 'react';
import { thumbnail } from '../state/view';

/** A photo's small picture. When it cannot be made just now the place stays empty, and it is asked for again. */
export function Thumb({ photo, className, style }: { photo: Photo; className?: string; style?: CSSProperties }) {
  const source = thumbnail(photo);
  const [failed, setFailed] = useState({ source, times: 0 });
  const [waiting, setWaiting] = useState(false);
  const times = failed.source === source ? failed.times : 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setWaiting(false), Math.min(30_000, 1000 * 2 ** times));
    return () => window.clearTimeout(timer);
  }, [waiting, times]);
  if (waiting && times) return null;
  return (
    <img
      key={times}
      alt=""
      draggable={false}
      decoding="async"
      src={source}
      className={cn(className)}
      style={style}
      onError={() => {
        setFailed({ source, times: times + 1 });
        setWaiting(true);
      }}
    />
  );
}
