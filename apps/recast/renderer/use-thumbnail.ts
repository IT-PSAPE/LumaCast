import { useEffect, useState } from 'react';
import type { FileInfo, RecastApi } from '../shared/api';

export type Thumbnail = { picture: string } | { peaks: number[] } | null;

const kept = 400;
const bars = 22;
const known = new Map<string, Promise<Thumbnail>>();

function load(api: RecastApi, file: FileInfo, key: string): Promise<Thumbnail> {
  const old = known.get(key);
  if (old) return old;
  const made = (file.kind === 'sound'
    ? api.wave(file.id, 0, file.duration ?? 0, bars).then((wave) => wave && { peaks: wave.peaks })
    : api.thumbnail(file.id).then((picture) => picture ? { picture } : null)).catch(() => null);
  known.set(key, made);
  if (known.size > kept) known.delete(known.keys().next().value!);
  return made;
}

/** The small picture of a file. Null while it is made, or when there is none. */
export function useThumbnail(api: RecastApi, file: FileInfo, version: number): Thumbnail {
  const key = `${file.id}:${version}`;
  const wanted = !file.problem && file.kind !== 'data' && file.kind !== 'other';
  const [found, setFound] = useState<{ key: string; thumbnail: Thumbnail }>();
  useEffect(() => {
    if (!wanted) return;
    let over = false;
    void load(api, file, key).then((thumbnail) => { if (!over) setFound({ key, thumbnail }); });
    return () => { over = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the file as it is on disk
  }, [api, key, wanted]);
  return wanted && found?.key === key ? found.thumbnail : null;
}
