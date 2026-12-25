import type { Photo } from "@lumacast/photo-model";

// Whether a file is a photo the library already has. Its size and capture time
// say so, together with its path or its name: memory cards reuse both.

export type Original = Pick<Photo, "path" | "name" | "size" | "capturedAt" | "modifiedAt">;

/** Memory cards keep times to two seconds. */
const timeOf = (o: Original) => o.capturedAt ?? `~${Math.round(Date.parse(o.modifiedAt) / 2000)}`;
/** For a file where the photo was. Saving it again changes its size, and drives and time zones shift its modified time; neither makes it another photo. */
export const sameInPlace = (a: Original, b: Original) =>
  a.capturedAt === b.capturedAt && (a.capturedAt !== null || a.size === b.size);

export class Originals {
  private readonly byPath = new Map<string, Photo[]>();
  private readonly byName = new Map<string, Photo[]>();
  private readonly names = new Set<string>();
  constructor(photos: Iterable<Photo>) {
    for (const photo of photos) this.add(photo);
  }
  private keyOf(photo: Original) {
    return `${photo.name}\n${photo.size}\n${timeOf(photo)}`;
  }
  add(photo: Photo) {
    push(this.byPath, photo.path, photo);
    push(this.byName, this.keyOf(photo), photo);
    this.names.add(photo.name);
  }
  at(path: string): readonly Photo[] {
    return this.byPath.get(path) ?? [];
  }
  /** Whether a file of this name could be one of the photos. */
  mayHave(name: string): boolean {
    return this.names.has(name);
  }
  /** The photo this file is, or null. A missing one is reclaimed from elsewhere only when no other fits. */
  match(file: Original): Photo | null {
    const here = this.at(file.path).find((photo) => sameInPlace(photo, file));
    if (here) return here;
    const named = this.byName.get(this.keyOf(file)) ?? [];
    return named.find((photo) => !photo.missing) ?? (named.length === 1 ? named[0]! : null);
  }
}
function push(map: Map<string, Photo[]>, key: string, photo: Photo) {
  const list = map.get(key);
  if (list) list.push(photo);
  else map.set(key, [photo]);
}
