import { isInside, sharedFolder, type Photo, type Shoot } from "@lumacast/photo-model";

/** Photos that share no folder with a shoot belong to it only when taken this close to one of its photos. */
const SAME_EVENT_MS = 12 * 3600_000;

export const dateName = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

type Origin = { shoot: Shoot; /** From this very folder, not from one around it. */ same: boolean };
type Clues = {
  /** The one this import has put photos into before. */
  begun?: Shoot | undefined;
  /** The one that came from the folder of this import. */
  from?: Origin | undefined;
  /** Those of the files that were in the library already. */
  here: readonly Shoot[];
  /** The name a person asked for. */
  name?: string | undefined;
  /** When the new photos were taken, and those of a shoot. */
  taken: readonly number[];
  takenIn: (shoot: Shoot) => readonly number[];
  /** Whether every file that may be in the library already has been looked at, and whether every file has. */
  hereKnown: boolean;
  allRead: boolean;
};

/**
 * The shoot new photos belong to: the one that came from this very folder; or, if all of them were taken close to
 * it, the one this import has begun, the only one of the photos already here, or the one that came from a folder
 * around this one. Null for a new one, undefined while too few files are read to tell.
 */
export function chooseShoot({ begun, from, here, name, taken, takenIn, hereKnown, allRead }: Clues): Shoot | null | undefined {
  if (!hereKnown && !allRead) return undefined;
  const one = begun ?? (from?.same || !here.length ? from?.shoot : here.length === 1 ? here[0] : undefined);
  if (!one || (name && one.name !== name)) return null;
  if (!begun && from?.same) return one;
  const times = takenIn(one);
  if (!taken.every((time) => times.some((other) => Math.abs(other - time) <= SAME_EVENT_MS))) return null;
  return allRead ? one : undefined;
}

/** The shoot that came from this same folder or from one around it; of several, the one with the closest folder. */
export function shootFrom(folder: string, isEvent: boolean, shoots: readonly Shoot[], photos: Iterable<Photo>): Origin | undefined {
  const folders = new Map<string, Set<string>>();
  for (const photo of photos) {
    const known = folders.get(photo.shootId);
    if (known) known.add(photo.folder);
    else folders.set(photo.shootId, new Set([photo.folder]));
  }
  // Shoots from before this was noted: only the very folder that holds all their photos is sure.
  const origin = ({ id, folder: noted }: Shoot) => noted ?? (isEvent && sharedFolder(folders.get(id) ?? []) === folder ? folder : null);
  let closest: { shoot: Shoot; origin: string } | undefined;
  for (const shoot of shoots) {
    const from = origin(shoot);
    if (from && isInside(folder, from) && from.length > (closest?.origin.length ?? 0)) closest = { shoot, origin: from };
  }
  return closest && { shoot: closest.shoot, same: closest.origin === folder };
}
