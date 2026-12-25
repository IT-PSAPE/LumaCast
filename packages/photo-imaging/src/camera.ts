import exifReader from "exif-reader";
import type { Metadata } from "sharp";
import type { RawInfo } from "@lumacast/photo-native";

// What the camera wrote about the picture, in the words the app shows.

const shutter = (seconds: number) => (seconds < 0.4 ? `1/${Math.round(1 / seconds)} s` : `${tidy(seconds)} s`);
const tidy = (value: number) => String(Number(value.toFixed(1)));

export function cameraFromExif(meta: Metadata): Record<string, string> {
  const camera: Record<string, string> = {};
  if (!meta.exif) return camera;
  try {
    const { Image: image, Photo: photo } = exifReader(meta.exif);
    if (image?.Make || image?.Model) camera.Camera = [image.Make, image.Model].filter(Boolean).join(" ");
    if (photo?.LensModel) camera.Lens = photo.LensModel;
    if (image?.Make) camera["Camera make"] = image.Make;
    if (image?.Model) camera["Camera model"] = image.Model;
    if (image?.Software) camera.Software = image.Software;
    if (photo?.SubjectDistance && Number.isFinite(photo.SubjectDistance)) camera["Focus distance"] = `${photo.SubjectDistance} m`;
    if (photo?.ExposureTime) camera.Shutter = shutter(photo.ExposureTime);
    if (photo?.FNumber) camera.Aperture = `f/${tidy(photo.FNumber)}`;
    if (photo?.ISOSpeedRatings) camera.ISO = String(photo.ISOSpeedRatings);
    if (photo?.FocalLength) camera["Focal length"] = `${tidy(photo.FocalLength)} mm`;
    if (photo?.DateTimeOriginal) camera.Captured = photo.DateTimeOriginal.toISOString();
  } catch {
    // Broken camera data must not keep a good picture from opening.
  }
  return camera;
}

/** Cameras mark Adobe RGB in a corner of the camera data when they leave the profile out. */
export function isAdobeRgb(meta: Metadata): boolean {
  if (meta.icc || !meta.exif) return false;
  try {
    const iop = (exifReader(meta.exif) as { Iop?: Record<string, unknown> }).Iop;
    return iop !== undefined && Object.values(iop).some((value) => typeof value === "string" && value.startsWith("R03"));
  } catch {
    return false;
  }
}

export function cameraFromRaw(raw: RawInfo): Record<string, string> {
  const camera: Record<string, string> = {};
  if (raw.make || raw.model) camera.Camera = [raw.make, raw.model].filter(Boolean).join(" ");
  if (raw.make) camera["Camera make"] = raw.make;
  if (raw.model) camera["Camera model"] = raw.model;
  if (raw.lens) camera.Lens = raw.lens;
  if (raw.iso > 0) camera.ISO = String(Math.round(raw.iso));
  if (raw.aperture > 0) camera.Aperture = `f/${tidy(raw.aperture)}`;
  if (raw.shutter > 0) camera.Shutter = shutter(raw.shutter);
  if (raw.focal > 0) camera["Focal length"] = `${tidy(raw.focal)} mm`;
  if (raw.bits > 0) camera["Sensor bit depth"] = String(raw.bits);
  if (raw.timestamp > 0) {
    // The camera's clock knows no time zone. Written as UTC, like EXIF dates, so RAW and JPEG files sort together.
    const t = new Date(raw.timestamp * 1000);
    camera.Captured = new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate(), t.getHours(), t.getMinutes(), t.getSeconds())).toISOString();
  }
  return camera;
}

/** The few fields an export keeps, as sharp writes them. */
export function exifForExport(camera: Record<string, string>) {
  const rational = (text = "") => {
    const value = text.match(/\d[\d.]*(\/\d+)?/)?.[0];
    return !value || value.includes("/") ? value : `${Math.round(Number(value) * 10)}/10`;
  };
  const taken = camera.Captured?.slice(0, 19).replace(/-/g, ":").replace("T", " ");
  const present = (fields: Record<string, string | undefined>) => Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => Boolean(entry[1])));
  return {
    IFD0: present({ Make: camera["Camera make"], Model: camera["Camera model"], DateTime: taken }),
    IFD2: present({
      DateTimeOriginal: taken, ExposureTime: rational(camera.Shutter), FNumber: rational(camera.Aperture?.slice(2)), ISOSpeedRatings: camera.ISO,
      FocalLength: rational(camera["Focal length"]), LensModel: camera.Lens,
    }),
  };
}
