/** Media files that travel inside a .cst bundle: which ones go in on export, and how they come back out on import. */
import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MediaAssetType } from '@lumacast/composition';
import { visitBundleMedia } from '@lumacast/protocol';
import type { BundleManifest, BundleMediaFile } from '@lumacast/protocol';
import { extractDeckBundleMediaEntry, type DeckBundleMediaFile } from './deck-bundle-archive';
import { isMediaLibraryReference, resolveLocalMediaSourcePath } from './media-source-path';

/** Every media source the manifest uses, with the kind it is used as. */
export function bundleMediaSources(manifest: Pick<BundleManifest, 'items' | 'themes' | 'overlays' | 'stages' | 'mediaAssets'>): Map<string, MediaAssetType> {
  const sources = new Map<string, MediaAssetType>();
  // The visitor only reads here; returning nothing leaves every source as it is.
  visitBundleMedia(structuredClone({ items: manifest.items, themes: manifest.themes, overlays: manifest.overlays, stages: manifest.stages }), ({ source, elementType }) => {
    if (!sources.has(source)) sources.set(source, elementType);
  });
  for (const asset of manifest.mediaAssets ?? []) {
    if (!sources.has(asset.src)) sources.set(asset.src, asset.type);
  }
  return sources;
}

async function fileSize(filePath: string): Promise<number | null> {
  const stats = await stat(filePath).catch(() => null);
  return stats?.isFile() ? stats.size : null;
}

/** About how many bytes the media files would add. Files that can't be read add nothing: they travel as missing. */
export async function estimateBundleMediaBytes(sources: Iterable<string>): Promise<number> {
  let total = 0;
  for (const source of sources) {
    const filePath = resolveLocalMediaSourcePath(source);
    if (filePath) total += (await fileSize(filePath)) ?? 0;
  }
  return total;
}

const SAFE_EXTENSION = /^\.[a-z0-9]{1,8}$/;

function entryLeaf(filePath: string, taken: Set<string>): string {
  const extension = path.extname(filePath).toLowerCase();
  const safeExtension = SAFE_EXTENSION.test(extension) ? extension : '';
  const base = path.basename(filePath, path.extname(filePath)).replace(/[^A-Za-z0-9 ._-]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'media';
  let leaf = `${base}${safeExtension}`;
  for (let index = 2; taken.has(leaf.toLowerCase()); index += 1) leaf = `${base}-${index}${safeExtension}`;
  taken.add(leaf.toLowerCase());
  return leaf;
}

/** The files to put in the bundle, and the manifest rows that say which source each one stands for. */
export async function collectBundleMediaFiles(manifest: BundleManifest): Promise<{ files: DeckBundleMediaFile[]; mediaFiles: BundleMediaFile[] }> {
  const files: DeckBundleMediaFile[] = [];
  const mediaFiles: BundleMediaFile[] = [];
  const taken = new Set<string>();
  const seenPaths = new Map<string, string>();
  for (const source of bundleMediaSources(manifest).keys()) {
    const filePath = resolveLocalMediaSourcePath(source);
    if (!filePath) continue;
    const size = await fileSize(filePath);
    if (size === null) continue;
    // Two sources for one file (a library reference and its old path) share one entry.
    let entry = seenPaths.get(filePath);
    if (!entry) {
      entry = `media/${entryLeaf(filePath, taken)}`;
      seenPaths.set(filePath, entry);
      files.push({ entry, path: filePath });
    }
    mediaFiles.push({ source, entry, size });
  }
  return { files, mediaFiles };
}

/**
 * Takes the media files out of the bundle and into the library, and points
 * the manifest at the library copies. A file that can't be read, or isn't the
 * kind of media it is used as, is left out: its uses show as missing.
 */
export async function adoptBundleMediaFiles(
  bundlePath: string,
  manifest: BundleManifest,
  adopt: (filePath: string, kind: MediaAssetType) => Promise<string | null>,
): Promise<BundleManifest> {
  const included = manifest.mediaFiles ?? [];
  if (included.length === 0) return manifest;
  const kinds = bundleMediaSources(manifest);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lumacast-import-'));
  const sourceChanges = new Map<string, string>();
  try {
    const adoptedEntries = new Map<string, string | null>();
    for (const [index, file] of included.entries()) {
      const kind = kinds.get(file.source);
      if (!kind) continue;
      if (!adoptedEntries.has(`${file.entry}:${kind}`)) {
        const extension = path.extname(file.entry).toLowerCase();
        const destination = path.join(directory, `${index}${SAFE_EXTENSION.test(extension) ? extension : ''}`);
        let adopted: string | null = null;
        try {
          await extractDeckBundleMediaEntry(bundlePath, file.entry, destination);
          adopted = await adopt(destination, kind);
        } catch {
          adopted = null;
        }
        adoptedEntries.set(`${file.entry}:${kind}`, adopted);
      }
      const adopted = adoptedEntries.get(`${file.entry}:${kind}`);
      if (adopted) sourceChanges.set(file.source, adopted);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  const next = structuredClone(manifest);
  visitBundleMedia(next, ({ source }) => sourceChanges.get(source));
  next.mediaAssets = next.mediaAssets?.map((asset) => ({ ...asset, src: sourceChanges.get(asset.src) ?? asset.src }));
  // A file that didn't come out is no longer in the bundle as far as import
  // is concerned: it needs connecting like any other missing file.
  next.mediaFiles = [];
  return next;
}

/** Goes by the text alone. Resolving a path can look for it, and on Windows looking is enough to contact a server. */
function namesLocalFile(source: string): boolean {
  // The browser ignores these too: control characters and spaces in front, tabs and line breaks anywhere.
  const read = source.replace(/[\t\n\r]/g, '').replace(/^[\0-\x20]+/, '');
  return /^(?:cast-media|file):/i.test(read) || path.posix.isAbsolute(read) || path.win32.isAbsolute(read);
}

function fileNameIn(source: string): string {
  let text = source;
  try {
    text = decodeURIComponent(source);
  } catch {
    // An odd name is still a name.
  }
  return text.split(/[\\/]/).pop() || 'media';
}

/**
 * A bundle comes from anybody, and names its files by path. One that is not in
 * the bundle, in the library or in this project already would let its author
 * pick any file of this computer to be copied into the library, shown and
 * passed on, or make Windows sign in to a server. Such a path becomes a library
 * reference to a file that is not there, so it is listed to connect like any
 * other missing file. Nothing here touches the disk.
 */
export function withoutForeignPaths(manifest: BundleManifest, isKnown: (source: string) => boolean): BundleManifest {
  const included = new Set((manifest.mediaFiles ?? []).map((file) => file.source));
  const replaced = new Map<string, { src: string; type: MediaAssetType; name: string }>();
  for (const [source, type] of bundleMediaSources(manifest)) {
    if (included.has(source) || isMediaLibraryReference(source)) continue;
    if (!namesLocalFile(source) || isKnown(source)) continue;
    const name = fileNameIn(source);
    const extension = /\.[a-z0-9]{1,12}$/.exec(name.toLowerCase())?.[0] ?? '';
    replaced.set(source, { src: `cast-media://library/${createHash('sha256').update(source).digest('hex')}${extension}`, type, name });
  }
  if (replaced.size === 0) return manifest;

  const next = structuredClone(manifest);
  visitBundleMedia(next, ({ source }) => replaced.get(source)?.src);
  const named = new Set(next.mediaAssets?.map((asset) => asset.src));
  next.mediaAssets = [
    ...(next.mediaAssets ?? []).map((asset) => ({ ...asset, src: replaced.get(asset.src)?.src ?? asset.src })),
    // Keeps the name of the file, which the reference no longer shows.
    ...[...replaced].filter(([source]) => !named.has(source)).map(([, { src, type, name }]) => ({ id: src, type, name, src, width: null, height: null, duration: null })),
  ];
  return next;
}
