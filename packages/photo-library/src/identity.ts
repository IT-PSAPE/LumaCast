import path from "node:path";
import type { Photo } from "@lumacast/photo-model";

// Whether a file is a photo the library already has. Its size and capture time
// say so, together with its path or its name: memory cards reuse both.

export type Original = Pick<Photo, "path" | "name" | "size" | "capturedAt" | "modifiedAt">;

/** Memory cards keep times to two seconds. */
const timeOf = (o: Original) => o.capturedAt ?? `~${Math.round(Date.parse(o.modifiedAt) / 2000)}`;
/** For a file where the photo was. Saving it again changes its size, and drives and time zones shift its modified time; neither makes it another photo. */
export const sameInPlace = (a: Original, b: Original) =>
  a.capturedAt === b.capturedAt && (a.capturedAt !== null || a.size === b.size);

/** A copy from a card may have got a number, as in IMG_1-2.jpg, because its name was taken. */
const cardName = (name: string) => {
  const { name: stem, ext } = path.parse(name);
  return stem.replace(/-\d+$/, "") + ext;
};

export class Originals {
  private readonly byPath = new Map<string, Photo[]>();
  private readonly byName = new Map<string, Photo[]>();
  /** By name on the card, size and modified time, which copies keep. */
  private readonly byStamp = new Map<string, Photo[]>();
  private readonly byCardName = new Map<string, Photo[]>();
  private readonly names = new Set<string>();
  constructor(photos: Iterable<Photo>) {
    for (const photo of photos) this.add(photo);
  }
  private keyOf(photo: Original, name = photo.name) {
    return `${name}\n${photo.size}\n${timeOf(photo)}`;
  }
  private stampOf(photo: Omit<Original, "capturedAt">, name: string) {
    return `${name}\n${photo.size}\n${photo.modifiedAt}`;
  }
  add(photo: Photo) {
    push(this.byPath, photo.path, photo);
    push(this.byName, this.keyOf(photo), photo);
    const onCard = cardName(photo.name);
    this.names.add(photo.name).add(onCard);
    push(this.byStamp, this.stampOf(photo, photo.name), photo);
    if (onCard === photo.name) return;
    push(this.byStamp, this.stampOf(photo, onCard), photo);
    push(this.byCardName, this.keyOf(photo, onCard), photo);
  }
  at(path: string): readonly Photo[] {
    return this.byPath.get(path) ?? [];
  }
  /** Whether a file of this name could be one of the photos. */
  mayHave(name: string): boolean {
    return this.names.has(name);
  }
  /** The photo this file is, if it has not changed since: it need not be read. */
  untouched(file: Omit<Original, "capturedAt">): Photo | undefined {
    return this.at(file.path).find((photo) => photo.size === file.size && photo.modifiedAt === file.modifiedAt);
  }
  /** The photo this file is, or null. A missing one is reclaimed from elsewhere only when no other fits. */
  match(file: Original): Photo | null {
    const here = this.at(file.path).find((photo) => sameInPlace(photo, file));
    if (here) return here;
    const named = this.byName.get(this.keyOf(file)) ?? [];
    return named.find((photo) => !photo.missing) ?? (named.length === 1 ? named[0]! : null);
  }
  /** All photos a file on a card may be, or have a copy in; `capturedAt` once it is known. Only their files can tell. */
  alike(file: Omit<Original, "capturedAt"> & { capturedAt?: string | null }): readonly Photo[] {
    const { capturedAt } = file, stamped = this.byStamp.get(this.stampOf(file, file.name)) ?? [];
    if (capturedAt === undefined) return stamped;
    const dated = { ...file, capturedAt }, key = this.keyOf(dated);
    const here = this.at(file.path).filter((photo) => sameInPlace(photo, dated));
    return [...new Set([...here, ...stamped, ...(this.byName.get(key) ?? []), ...(this.byCardName.get(key) ?? [])])];
  }
}
function push(map: Map<string, Photo[]>, key: string, photo: Photo) {
  const list = map.get(key);
  if (list) list.push(photo);
  else map.set(key, [photo]);
}
