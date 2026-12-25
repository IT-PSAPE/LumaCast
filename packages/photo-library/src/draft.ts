import type { Photo, Shoot } from "@lumacast/photo-model";
import type { ImportNote } from "./catalog-schema.js";

/** A mutation's private view: committed photos and shoots are replaced, never changed in place. */
export class Draft {
  readonly changed = new Map<string, Photo | null>();
  private readonly owned = new Set<string>();
  constructor(private readonly base: ReadonlyMap<string, Photo>, public shoots: readonly Shoot[], public imports: readonly ImportNote[]) {}
  get(id: string): Photo | undefined {
    return this.changed.has(id) ? (this.changed.get(id) ?? undefined) : this.base.get(id);
  }
  /** The photo, or a NOT_FOUND error. */
  need(id: string): Photo {
    const photo = this.get(id);
    if (!photo) throw new Error(`NOT_FOUND: Photo ${id}`);
    return photo;
  }
  /** A mutable private copy. Its recipe is shared and must be replaced, not changed. */
  edit(id: string): Photo {
    const current = this.need(id);
    if (this.owned.has(id)) return current;
    const copy = { ...current };
    this.owned.add(id);
    this.changed.set(id, copy);
    return copy;
  }
  *photos(): Iterable<Photo> {
    for (const [id, photo] of this.base) if (!this.changed.has(id)) yield photo;
    for (const photo of this.changed.values()) if (photo) yield photo;
  }
  add(photo: Photo) {
    this.changed.set(photo.id, photo);
  }
  remove(id: string) {
    this.owned.delete(id);
    this.changed.set(id, null);
  }
  shoot(id: string): Shoot {
    const shoot = this.shoots.find((s) => s.id === id);
    if (!shoot) throw new Error(`NOT_FOUND: Shoot ${id}`);
    return shoot;
  }
}
