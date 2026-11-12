import type { Photo } from "@lumacast/photo-model";

/** A mutation's private view: committed photos are never mutated in place. */
export class Draft {
  readonly changed = new Map<string, Photo | null>();
  readonly slots = new Map<string, number>();
  private readonly owned = new Set<string>();
  constructor(private readonly base: ReadonlyMap<string, Photo>) {}
  get(id: string): Photo | undefined {
    return this.changed.has(id)
      ? (this.changed.get(id) ?? undefined)
      : this.base.get(id);
  }
  /** A mutable private copy of a committed photo. */
  edit(id: string): Photo | undefined {
    const current = this.get(id);
    if (!current || this.owned.has(id)) return current;
    const copy: Photo = {
      ...current,
      history: [...current.history],
      future: [...current.future],
      ...(current.metadata ? { metadata: { ...current.metadata } } : {}),
    };
    this.owned.add(id);
    this.changed.set(id, copy);
    return copy;
  }
  add(photo: Photo) {
    this.owned.add(photo.id);
    this.changed.set(photo.id, photo);
  }
  remove(id: string) {
    this.owned.delete(id);
    this.changed.set(id, null);
  }
  paths(except?: string): Set<string> {
    const out = new Set<string>();
    for (const [id, photo] of this.base)
      if (id !== except && this.changed.get(id) !== null)
        out.add((this.changed.get(id) ?? photo).path);
    for (const [id, photo] of this.changed)
      if (photo && id !== except && !this.base.has(id)) out.add(photo.path);
    return out;
  }
}

/** Moves the given photos to their recorded catalog positions. */
export function reinsert(
  photos: Map<string, Photo>,
  slots: ReadonlyMap<string, number>,
): Map<string, Photo> {
  const all = [...photos.values()];
  const moved = all
    .filter((p) => slots.has(p.id))
    .sort((a, b) => slots.get(a.id)! - slots.get(b.id)!);
  const rest = all.filter((p) => !slots.has(p.id));
  for (const photo of moved)
    rest.splice(Math.min(slots.get(photo.id)!, rest.length), 0, photo);
  return new Map(rest.map((p) => [p.id, p]));
}
