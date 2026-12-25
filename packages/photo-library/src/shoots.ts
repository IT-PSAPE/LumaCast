import { randomUUID } from "node:crypto";
import path from "node:path";
import { defaultAutoSettings, type Photo, type Shoot } from "@lumacast/photo-model";

export const newShoot = (name: string, createdAt = new Date().toISOString()): Shoot => ({
  id: randomUUID(), name, createdAt, auto: defaultAutoSettings(),
});
export const takenAt = (photo: Pick<Photo, "capturedAt" | "modifiedAt">) => photo.capturedAt ?? photo.modifiedAt;

/**
 * Gives photos whose shoot is unknown (from before there were shoots) one named
 * after their folder. Returns the photos that moved and the shoots to add.
 */
export function adoptShoots(photos: Iterable<Photo>, shoots: readonly Shoot[]): { moved: Photo[]; added: Shoot[] } {
  const known = new Set(shoots.map((shoot) => shoot.id));
  const byFolder = new Map<string, string>();
  const homeless: Photo[] = [];
  for (const photo of photos) {
    if (known.has(photo.shootId)) byFolder.set(photo.folder, photo.shootId);
    else homeless.push(photo);
  }
  const added = new Map<string, Shoot>();
  const moved = homeless.map((photo) => {
    let shootId = byFolder.get(photo.folder);
    if (!shootId) {
      const shoot = newShoot(path.basename(photo.folder) || photo.folder, photo.importedAt);
      added.set(shoot.id, shoot);
      byFolder.set(photo.folder, (shootId = shoot.id));
    }
    const shoot = added.get(shootId);
    if (shoot && photo.importedAt < shoot.createdAt) shoot.createdAt = photo.importedAt;
    return Object.freeze({ ...photo, shootId });
  });
  return { moved, added: [...added.values()] };
}

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const byCreation = (shoots: readonly Shoot[]) => [...shoots].sort((a, b) => compare(a.createdAt, b.createdAt));

/** The order photos are kept and shown in: by shoot, then as they were taken. */
export function inOrder(photos: Iterable<Photo>, shoots: readonly Shoot[]): Map<string, Photo> {
  const place = new Map(shoots.map((shoot, i) => [shoot.id, i]));
  return new Map(
    [...photos]
      .sort((a, b) =>
        (place.get(a.shootId) ?? 0) - (place.get(b.shootId) ?? 0) || compare(takenAt(a), takenAt(b)) || byName.compare(a.name, b.name) || compare(a.id, b.id))
      .map((photo) => [photo.id, photo]),
  );
}
