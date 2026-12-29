import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { MAX_PHOTO_BATCH_SIZE, imageExtensions } from "@lumacast/photo-model";
import { isHousekeepingFolder } from "./housekeeping.js";

const extensions = new Set(imageExtensions.map((ext) => `.${ext}`));
export const isImage = (file: string) => extensions.has(path.extname(file).toLowerCase());

/** What cameras and editors write beside a photo: IMG_1.xmp or IMG_1.CR2.xmp. `photo`: its name, or that without the extension. */
export const isSidecar = (file: string, photo: string) => {
  const [name, stem] = [file.toLowerCase(), path.parse(photo).name.toLowerCase()];
  return /\.(xmp|thm|wav|aae|dop|pp3)$/.test(name) && (name.startsWith(`${photo.toLowerCase()}.`) || name.slice(0, name.lastIndexOf(".")) === stem);
};

export type ImportError = { path: string; message: string };

/**
 * Resolves what the user chose into image files: folders are walked (symlinks
 * and hidden files skipped), each real path is visited once, and an explicitly chosen file of an
 * unsupported type is reported rather than ignored.
 */
export async function collectImportCandidates(
  inputs: readonly string[],
  stopped: () => boolean = () => false,
): Promise<{ candidates: string[]; errors: ImportError[] }> {
  const candidates: string[] = [];
  const visited = new Set<string>();
  const errors: ImportError[] = [];
  let limitReached = false;
  // What a folder lists needs no asking about: with the folder's real path, its own is real, and its kind is told.
  const walk = async (input: string, listed?: "folder" | "file"): Promise<void> => {
    if (limitReached || stopped()) return;
    try {
      const canonical = listed ? input : await realpath(input);
      if (visited.has(canonical)) return;
      visited.add(canonical);
      if (listed ? listed === "folder" : (await stat(canonical)).isDirectory()) {
        for (const item of await readdir(canonical, { withFileTypes: true })) {
          if (limitReached) break;
          // Hidden files include the "._" twins macOS leaves on memory cards.
          if (item.isSymbolicLink() || item.name.startsWith(".")) continue;
          const file = path.join(canonical, item.name);
          if (!item.isDirectory()) await walk(file, "file");
          else if (!isHousekeepingFolder(file)) await walk(file, "folder");
        }
      } else if (isImage(canonical)) {
        if (candidates.length >= MAX_PHOTO_BATCH_SIZE) {
          limitReached = true;
          errors.push({
            path: input,
            message: `Import limit: choose at most ${MAX_PHOTO_BATCH_SIZE.toLocaleString("en-US")} photos at a time`,
          });
          return;
        }
        candidates.push(canonical);
      } else if (!listed)
        errors.push({
          path: input,
          message:
            "Unsupported format. Choose JPEG, PNG, WebP, single-page TIFF or camera RAW.",
        });
    } catch (e) {
      errors.push({ path: input, message: (e as Error).message });
    }
  };
  for (const input of inputs) {
    if (limitReached) break;
    await walk(input);
  }
  const byName = new Intl.Collator("en", { numeric: true });
  return { candidates: candidates.sort(byName.compare), errors };
}
