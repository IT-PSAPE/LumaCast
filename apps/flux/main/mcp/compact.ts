import {
  adjustmentControls,
  asArrived,
  imageToOutput,
  shownCrop,
  type Photo,
  type PhotoMeasures,
  type Recipe,
  type RenderStats,
} from '@lumacast/photo-model';

// Photos in few words: only what is set, and numbers no longer than they mean something.

const round = (value: number, digits = 2) => Number(value.toFixed(digits));
const short = (value: unknown): unknown =>
  typeof value === 'number' ? round(value, 3)
  : Array.isArray(value) ? value.map(short)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, part]) => [key, short(part)]))
  : value;
const sliders = new Set<string>(adjustmentControls.map(([key]) => key));

/** What was done to a photo, or undefined for nothing. The lens is given by name. */
export function compactEdit(photo: Photo): Record<string, unknown> | undefined {
  const start = asArrived(photo);
  const edit: Record<string, unknown> = {};
  for (const key of Object.keys(start) as (keyof Recipe)[]) {
    const value = photo.recipe[key];
    if (JSON.stringify(value) === JSON.stringify(start[key])) continue;
    edit[key] = sliders.has(key) ? value : short(value);
  }
  return Object.keys(edit).length ? edit : undefined;
}
const percent = (share: number) => round(share * 100, 1);

export function compactMeasures(m: PhotoMeasures) {
  return {
    sharp: Math.round(m.sharpness),
    bright: round(m.brightness),
    ...(m.blackShare > 0.005 && { black: percent(m.blackShare) }),
    ...(m.whiteShare > 0.005 && { white: percent(m.whiteShare) }),
    ...(m.faces.length && { faces: m.faces.length, faceSharp: Math.round(Math.max(...m.faces.map((face) => face.sharpness))) }),
    ...(m.tilt !== null && Math.abs(m.tilt) >= 0.25 && { tilt: round(m.tilt, 1) }),
  };
}
export function compactPhoto(photo: Photo, id: string) {
  return {
    id,
    name: photo.name,
    ...(photo.capturedAt && { time: photo.capturedAt.slice(0, 19) }),
    ...(photo.height > photo.width && { portrait: true }),
    ...(photo.flag && { flag: photo.flag }),
    ...(photo.rating && { stars: photo.rating }),
    ...(photo.missing && { missing: true }),
    ...(photo.measures ? compactMeasures(photo.measures) : { measured: false }),
    edit: compactEdit(photo),
  };
}
export function compactStats(s: RenderStats) {
  return {
    mean: round(s.mean), median: round(s.median), low: round(s.low), high: round(s.high), contrast: round(s.contrast),
    black: percent(s.blackShare), white: percent(s.whiteShare), saturation: round(s.saturation), warmth: round(s.warmth, 1), tint: round(s.tint, 1),
  };
}
/** Faces as [x, y, width, height] in the finished picture, so a crop can be checked by numbers. Outside 0..1 is cut off. */
export function facesInPicture(photo: Photo) {
  return (photo.measures?.faces ?? []).map((face) => {
    const corners = [[face.x, face.y], [face.x + face.width, face.y], [face.x, face.y + face.height], [face.x + face.width, face.y + face.height]]
      .map(([x, y]) => imageToOutput([x!, y!], photo, photo.recipe));
    const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { box: [x, y, Math.max(...xs) - x, Math.max(...ys) - y].map((value) => round(value)), sharp: Math.round(face.sharpness) };
  });
}
export const compactCrop = (photo: Photo) => short(shownCrop(photo, photo.recipe));
