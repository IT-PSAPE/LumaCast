import { lensProfileSchema, type LensProfile } from "@lumacast/photo-model";
import type { LensMatch } from "./engine-types.js";
import database from "./lensfun/profiles.json";

// Finds the calibration for a camera, lens and focal length in the Lensfun data.

type Sample = { model: string; focal: number; [key: string]: string | number };
type Lens = {
  id: string;
  maker: string;
  models: string[];
  mounts: string[];
  crop: number;
  aspect: number;
  distortion: Sample[];
  tca: Sample[];
  vignetting: Sample[];
};
type Camera = { maker: string; models: string[]; crop: number; mount: string };
const db = database as unknown as { revision: string; cameras: Camera[]; lenses: Lens[] };

export type LensChoice = { id: string; name: string; maker: string };
export const lensDatabaseInfo = { source: "Lensfun", revision: db.revision, lenses: db.lenses.length, cameras: db.cameras.length };

const makers = /\b(canon|nikon|sony|corporation|imaging|inc\.?|fujifilm|fuji|olympus|om digital solutions|panasonic|ricoh|pentax|leica camera ag)\b/g;
const plain = (text: string) => text.toLowerCase().replace(makers, "").replace(/[^a-z0-9.]/g, "");
const number = (text?: string) => (text ? Number(text.replace(/^f\//, "").match(/[\d.]+/)?.[0]) : NaN);

/** What tells one lens from another: focal lengths, widest apertures, and the letters after them. */
type LensName = { focal: string; aperture: string; traits: Set<string> };
// Written by some and left out by others, without meaning a different lens.
const noise = new Set(["lens", "zoom", "nikkor", "art", "sports", "contemporary", "a", "c", "s", "if", "af", "afs", "ed", "aspherical", "asph", "macro", "sigma", "tamron", "tokina", "samyang", "zeiss", "zf.2", "ze", "rokinon"]);
function readName(text: string): LensName | null {
  const name = text.toLowerCase().replace(makers, " ").replace(/\|.*$/, " ").replace(/\bmark\s+/g, "").replace(/af-s/g, "afs");
  const focal = name.match(/(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*mm/);
  const aperture = name.match(/(?:f\/?|1:)\s*(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?/);
  if (!focal || !aperture) return null;
  const pair = (m: RegExpMatchArray) => [m[1], m[2]].filter(Boolean).map((n) => Number(n)).join("-");
  const rest = name.replace(focal[0], " ").replace(aperture[0], " ");
  return { focal: pair(focal), aperture: pair(aperture), traits: new Set(rest.split(/[^a-z0-9.]+/).filter((word) => word && !noise.has(word))) };
}
const sameName = (a: LensName, b: LensName) =>
  a.focal === b.focal && a.aperture === b.aperture && a.traits.size === b.traits.size && [...a.traits].every((word) => b.traits.has(word));

function interpolate(samples: Sample[], focal: number): Sample | null {
  const sorted = [...samples].sort((a, b) => a.focal - b.focal);
  const exact = sorted.find((s) => Math.abs(s.focal - focal) < 0.05);
  if (exact) return exact;
  const lo = sorted.filter((s) => s.focal < focal).at(-1), hi = sorted.find((s) => s.focal > focal);
  if (!lo || !hi) {
    // Cameras round the focal length; a hair outside the measured range is still the same end of the zoom.
    const end = lo ?? hi;
    return end && Math.abs(end.focal - focal) <= end.focal * 0.03 ? { ...end, focal } : null;
  }
  if (lo.model !== hi.model) return null;
  const t = (focal - lo.focal) / (hi.focal - lo.focal);
  const result: Sample = { model: lo.model, focal };
  for (const key of new Set([...Object.keys(lo), ...Object.keys(hi)])) {
    if (key === "model" || key === "focal") continue;
    const fallback = ["kr", "kb", "vr", "vb"].includes(key) ? 1 : 0;
    result[key] = Number(lo[key] ?? fallback) * (1 - t) + Number(hi[key] ?? fallback) * t;
  }
  return result;
}

const fail = (message: string): LensMatch => ({ profile: null, message, warnings: [] });

/** The camera's entries, or none. Some bodies write their maker into the model as well. */
function camerasFor(metadata: Record<string, string>): Camera[] {
  const names = [metadata.Camera, metadata["Camera model"]].filter(Boolean).map((name) => plain(name!));
  return db.cameras.filter((camera) => camera.models.some((model) => names.includes(plain(model))));
}
const fits = (lens: Lens, cameras: Camera[]) =>
  cameras.some((camera) => lens.crop <= camera.crop * 1.01 && lens.mounts.includes(camera.mount));

/** Shading depends on aperture and distance. Without the distance it is used only when every distance agrees closely. */
function shading(lens: Lens, focal: number, metadata: Record<string, string>): Sample | null {
  const aperture = number(metadata.Aperture), distance = number(metadata["Focus distance"]);
  const near = lens.vignetting.filter((s) => Math.abs(Number(s.aperture) - aperture) < 0.05);
  const groups = [...new Set(near.map((s) => Number(s.distance)))]
    .map((d) => interpolate(near.filter((s) => Number(s.distance) === d), focal))
    .filter((s): s is Sample => s !== null);
  const known = groups.find((s) => Math.abs(Number(s.distance) - distance) < Math.max(0.1, distance * 0.05));
  if (known) return known;
  const light = (s: Sample) => 1 + Number(s.k1) + Number(s.k2) + Number(s.k3);
  return groups.length > 1 && groups.every((s) => Math.abs(light(s) - light(groups[0]!)) < 0.06) ? groups.at(-1)! : null;
}

function build(lens: Lens, crop: number, focal: number, metadata: Record<string, string>): LensMatch {
  const d = interpolate(lens.distortion, focal), t = interpolate(lens.tca, focal), v = shading(lens, focal, metadata);
  const name = lens.models[0]!;
  if (!d && !t && !v) return fail(`No measurements for ${name} at ${focal} mm`);
  const warnings: string[] = [];
  if (!d) warnings.push("Distortion is not measured at this focal length");
  if (!t) warnings.push("Color fringes are not measured at this focal length");
  if (!v) warnings.push("Corner light is not measured at this aperture");
  const val = (s: Sample, key: string, fallback = 0) => Number(s[key] ?? fallback);
  const profile: LensProfile = lensProfileSchema.parse({
    id: lens.id,
    name,
    source: "Lensfun",
    revision: db.revision,
    cameraCrop: crop,
    calibrationCrop: lens.crop,
    aspect: lens.aspect,
    focal,
    distortion: d && { model: d.model, terms: d.model === "ptlens" ? [val(d, "a"), val(d, "b"), val(d, "c")] : [val(d, "k1"), val(d, "k2"), 0] },
    tca: t && {
      model: t.model,
      terms: t.model === "linear" ? [0, 0, val(t, "kr", 1), 0, 0, val(t, "kb", 1)] : [val(t, "br"), val(t, "cr"), val(t, "vr", 1), val(t, "bb"), val(t, "cb"), val(t, "vb", 1)],
    },
    vignette: v && [val(v, "k1"), val(v, "k2"), val(v, "k3")],
  });
  return { profile, message: `${name} at ${focal} mm`, warnings };
}

/** The calibration for the lens the file names. Never picks between two different lenses. */
export function matchLensProfile(metadata: Record<string, string>): LensMatch {
  const { Lens: name, Camera: camera } = metadata;
  const focal = number(metadata["Focal length"]);
  if (!name) return fail("The file does not name its lens");
  if (!camera || !(focal > 0)) return fail("The file does not say how it was taken");
  const cameras = camerasFor(metadata);
  if (!cameras.length) return fail(`${camera} is not in the lens database`);
  const crop = cameras[0]!.crop;
  if (cameras.some((c) => c.crop !== crop)) return fail(`${camera} has more than one sensor size`);
  const fitting = db.lenses.filter((lens) => fits(lens, cameras));
  let matches = fitting.filter((lens) => lens.models.some((model) => plain(model) === plain(name)));
  if (!matches.length) {
    const wanted = readName(name);
    if (wanted) matches = fitting.filter((lens) => lens.models.some((model) => {
      const own = readName(model);
      return own !== null && sameName(own, wanted);
    }));
  }
  if (!matches.length) return fail(`${name} is not in the lens database`);
  // One lens can be measured on several sensor sizes; the closest one counts.
  const closest = Math.max(...matches.map((lens) => lens.crop));
  const found = matches.filter((lens) => lens.crop === closest).map((lens) => build(lens, crop, focal, metadata));
  const usable = found.filter((match) => match.profile);
  const terms = (match: LensMatch) => JSON.stringify([match.profile!.distortion, match.profile!.tca]);
  if (usable.some((match) => terms(match) !== terms(usable[0]!))) return fail(`${name} could be more than one lens`);
  return usable[0] ?? found[0]!;
}

/** Lenses that fit the camera, the likeliest first; every lens when the camera is unknown. */
export function listLenses(metadata: Record<string, string>, query = ""): LensChoice[] {
  const cameras = camerasFor(metadata);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const wanted = metadata.Lens ? readName(metadata.Lens) : null;
  const focal = number(metadata["Focal length"]);
  const seen = new Set<string>();
  return db.lenses
    .filter((lens) => {
      const name = lens.models[0]!, text = `${lens.maker} ${lens.models.join(" ")}`.toLowerCase();
      if (cameras.length && !fits(lens, cameras)) return false;
      if (!words.every((word) => text.includes(word) || plain(text).includes(plain(word)))) return false;
      const key = `${lens.maker}|${name}`;
      return !seen.has(key) && Boolean(seen.add(key));
    })
    .map((lens) => {
      const name = lens.models[0]!, own = readName(name);
      const score = (own && wanted && own.focal === wanted.focal ? 4 : 0) + (own && wanted && own.aperture === wanted.aperture ? 1 : 0) + (focal > 0 && interpolate(lens.distortion, focal) ? 2 : 0);
      return { score, choice: { id: lens.id, name, maker: lens.maker } };
    })
    .sort((a, b) => b.score - a.score || a.choice.maker.localeCompare(b.choice.maker) || a.choice.name.localeCompare(b.choice.name, undefined, { numeric: true }))
    .slice(0, 200)
    .map(({ choice }) => choice);
}

/** The calibration for a lens the person chose. */
export function lensProfileById(metadata: Record<string, string>, lensId: string): LensMatch {
  const chosen = db.lenses.find((lens) => lens.id === lensId);
  if (!chosen) return fail("This lens is not in the lens database");
  const focal = number(metadata["Focal length"]);
  const zoom = [...chosen.distortion, ...chosen.tca].map((s) => s.focal);
  const used = focal > 0 ? focal : new Set(zoom).size === 1 ? zoom[0]! : NaN;
  if (!(used > 0)) return fail("The file does not say its focal length");
  const cameras = camerasFor(metadata), crop = cameras[0]?.crop ?? chosen.crop;
  // The same lens measured on the sensor size closest to this camera.
  const same = db.lenses.filter((lens) => lens.maker === chosen.maker && lens.models[0] === chosen.models[0] && lens.crop <= crop * 1.01);
  const best = same.sort((a, b) => b.crop - a.crop)[0] ?? chosen;
  return build(best, crop, used, metadata);
}
