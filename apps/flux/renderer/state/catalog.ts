import type { AppDelta, Photo } from '@lumacast/photo-model';
import type { State } from './store';

export type Catalog = Pick<State, 'version' | 'photos' | 'order' | 'shoots' | 'jobs' | 'auto' | 'imports' | 'history'>;

/** Brings the window's copy of the library up to date. Photos that did not change stay the same objects. */
export function applyDelta(catalog: Catalog, delta: AppDelta): Catalog {
  const { version, shoots, jobs, auto, imports, history } = delta;
  const rest = { version, shoots, jobs, auto, imports, history };
  if (delta.full) {
    const { photos } = delta.full;
    return { ...rest, photos: new Map(photos.map((photo) => [photo.id, photo])), order: photos.map((photo) => photo.id) };
  }
  if (!delta.upserts.length && !delta.removed.length && !delta.order) return { ...rest, photos: catalog.photos, order: catalog.order };
  const photos = new Map<string, Photo>(catalog.photos);
  for (const photo of delta.upserts) photos.set(photo.id, photo);
  for (const id of delta.removed) photos.delete(id);
  return { ...rest, photos, order: delta.order ?? catalog.order.filter((id) => photos.has(id)) };
}
