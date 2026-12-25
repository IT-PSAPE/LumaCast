import type { Flag, PhotoMeasures } from "@lumacast/photo-model";

// Choosing the good frames of a batch by their numbers. Everything is judged
// against the rest of the batch: a dim hall is not a mistake when the whole
// evening was dim.

/** `time` is when it was taken, or for want of that the file's date, which orders photos but says nothing about bursts. */
export type Candidate = { id: string; time: string; taken: boolean; flag: Flag | null; measures: PhotoMeasures };

/** Sharpness from here up looks sharp, and below BLURRED nobody would use the photo. In between, the rest of the batch decides. */
const SHARP = 60;
const BLURRED = 20;
const BLUR_SHARE = 0.6;
/** Faces smaller than this share of the picture's width are the crowd, not who the photo is of. */
const PORTRAYED = 0.03;
const BLACK_FRAME = 0.035;
const LOST_SHARE = 0.5;
/** A picture as bright as this needs no brightening. */
const LIT = 0.45;
/** Frames of one moment: taken within this time of each other and nearly the same picture. */
const BURST_MS = 4000;
const BURST_BITS = 20;
const TWIN_BITS = 6;

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

export function bitsApart(a: string, b: string): number {
  let bits = 0;
  for (let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`); x; x &= x - 1n) bits++;
  return bits;
}

/** How sharp the people the photo is of are, or null when it is not of people. */
function faceFocus({ faces }: PhotoMeasures): number | null {
  const largest = Math.max(0, ...faces.map((face) => face.width));
  return largest >= PORTRAYED ? median(faces.filter((face) => face.width >= largest * 0.6).map((face) => face.sharpness)) : null;
}
export const focusOf = (measures: PhotoMeasures) => faceFocus(measures) ?? measures.sharpness;
/** Above SHARP the numbers do not rank photos, so there nothing counts as softer. */
const clearlySofter = (focus: number, than: number) => focus < SHARP && focus < 0.7 * than;
const faceClearlySofter = (measures: PhotoMeasures, than: PhotoMeasures) => {
  const face = faceFocus(measures);
  return face !== null && clearlySofter(face, focusOf(than));
};
const spoiled = (m: PhotoMeasures) => m.brightness < BLACK_FRAME || m.blackShare > 0.85 || m.whiteShare > LOST_SHARE;
/** About how many stops too dark: a flash that did not fire leaves a frame sharp and noisy. */
const stopsDark = (m: PhotoMeasures) => Math.max(0, 2.2 * Math.log2(LIT / Math.max(m.brightness, 0.01)));
/** Between frames that are sharp enough to choose from, so the light decides sooner than the last bit of sharpness. */
const quality = (m: PhotoMeasures) => focusOf(m) + 0.2 * m.sharpness - 20 * stopsDark(m) - 60 * m.whiteShare - 30 * Math.max(0, m.blackShare - 0.1) + 4 * Math.min(3, m.faces.length);

/** Photos of one moment, in the order they were taken. */
function moments(photos: Candidate[]): Candidate[][] {
  const groups: Candidate[][] = [];
  for (const photo of [...photos].sort((a, b) => (a.time < b.time ? -1 : 1))) {
    const last = groups.at(-1);
    const near = last?.some((other) => {
      const bits = bitsApart(other.measures.fingerprint, photo.measures.fingerprint);
      return bits <= TWIN_BITS || (bits <= BURST_BITS && photo.taken && other.taken && Date.parse(photo.time) - Date.parse(other.time) <= BURST_MS);
    });
    if (near) last!.push(photo);
    else groups.push([photo]);
  }
  return groups;
}

/**
 * Flags for photos that have none: the best of each moment is a pick, and what
 * failed is a reject. The rest stays open, because which of several good frames
 * has the best expression is for someone who looks. What a person flagged stays,
 * and their pick stands for its moment.
 */
export function choosePicks(photos: Candidate[]): Map<string, Flag> {
  const enough = Math.max(BLURRED, Math.min(SHARP, BLUR_SHARE * median(photos.map((photo) => focusOf(photo.measures)))));
  const flags = new Map<string, Flag>();
  const failed = ({ measures }: Candidate) => spoiled(measures) || Math.max(measures.sharpness, focusOf(measures)) < enough;
  for (const group of moments(photos)) {
    const open = group.filter((photo) => !photo.flag);
    let best = group.find((photo) => photo.flag === "pick");
    if (!best) {
      // A sharp picture with a soft face may be a mistake, or be about something else, so it is no pick.
      const usable = open.filter((photo) => !failed(photo) && focusOf(photo.measures) >= enough);
      const sharpest = Math.max(...usable.map((photo) => focusOf(photo.measures)));
      best = usable.filter((photo) => !clearlySofter(focusOf(photo.measures), sharpest)).sort((a, b) => quality(b.measures) - quality(a.measures))[0];
      if (best) flags.set(best.id, "pick");
    }
    for (const photo of open)
      if (photo !== best && (failed(photo) || (best && faceClearlySofter(photo.measures, best.measures)))) flags.set(photo.id, "reject");
  }
  return flags;
}
