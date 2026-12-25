import { z } from "zod";
import type { Photo } from "./model.js";

/** How exported files are called: prefix, name and suffix, with a hyphen between two parts that bring no separator of their own. */
export const exportNamingSchema = z
  .object({
    /** The photo's own name, or `custom` for all of them. */
    base: z.enum(["original", "custom"]).default("original"),
    custom: z.string().max(80).default(""),
    prefix: z.string().max(40).default(""),
    suffix: z.enum(["none", "number", "date", "text"]).default("none"),
    /** The number of the first photo. */
    start: z.number().int().min(0).max(999_999).default(1),
    /** For the suffix `text`. */
    text: z.string().max(80).default(""),
  })
  .strict();
export type ExportNaming = z.output<typeof exportNamingSchema>;

/** Remembered choices; a string is the suffix of an earlier version. What cannot be read is the original name. */
export function readExportNaming(saved: unknown): ExportNaming {
  const asked = typeof saved === "string" ? { suffix: saved ? "text" : "none", text: saved } : (saved ?? {});
  const read = exportNamingSchema.safeParse(asked);
  return read.success ? read.data : exportNamingSchema.parse({});
}

/** Names Windows keeps for itself, with any extension. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
/** A text as a name that every file system takes; empty when nothing is left of it. */
export function fileSafe(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "-").replace(/^[. ]+|[. ]+$/g, "");
  return RESERVED.test(clean) ? clean.replace(/^[^.]+/, "$&-") : clean;
}

/** File systems take 255 bytes; this leaves room for the extension and a number against overwriting. */
const MAX_BYTES = 230;
const bytes = (text: string) => new TextEncoder().encode(text).length;
const join = (a: string, b: string) => (a && b && !/[-_. ]$/.test(a) && !/^[-_. ]/.test(b) ? `${a}-${b}` : a + b);
const key = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * The file name of each photo, in the order given, which is the order they are numbered in. No two are the same, nor
 * the same as one that is `taken`: those get "-1", "-2".
 */
export function exportNames(
  photos: readonly Pick<Photo, "name" | "capturedAt" | "modifiedAt">[],
  naming: ExportNaming,
  format: "jpeg" | "png" | "webp",
  taken: Iterable<string> = [],
): string[] {
  const used = new Set([...taken].map(key)), ext = format === "jpeg" ? "jpg" : format;
  const digits = Math.max(3, String(naming.start + photos.length - 1).length);
  /** Where to go on looking for a free number, so that thousands under one name stay fast. */
  const tried = new Map<string, number>();
  return photos.map((photo, i) => {
    const suffix = {
      none: "", text: "", date: (photo.capturedAt ?? photo.modifiedAt).slice(0, 10), number: String(naming.start + i).padStart(digits, "0"),
    }[naming.suffix];
    const base = [...((naming.base === "custom" && fileSafe(naming.custom)) || photo.name.replace(/\.[^.]*$/, ""))];
    const text = naming.suffix === "text" ? [...naming.text] : [], prefix = [...naming.prefix];
    const whole = () => fileSafe(join(join(prefix.join(""), base.join("")), suffix || text.join(""))) || "Photo";
    // The name gives way first, never the number or date.
    for (const part of [base, text, prefix]) while (part.length > 1 && bytes(whole()) > MAX_BYTES) part.pop();
    const name = whole();
    for (let n = tried.get(key(name)) ?? 0; ; n++) {
      const file = `${name}${n ? `-${n}` : ""}.${ext}`;
      if (used.has(key(file))) continue;
      used.add(key(file));
      tried.set(key(name), n + 1);
      return file;
    }
  });
}
