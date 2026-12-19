import type { CastRepository } from '@lumacast/persistence-sqlite';
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import type { PersistenceMethodName } from './persistence-protocol';

const MEDIA_EDITS = new Set<PersistenceMethodName>([
  'createElement', 'createElementsBatch', 'updateElement', 'updateElementsBatch',
  'createTheme', 'updateTheme', 'createStage', 'updateStage', 'createOverlay', 'updateOverlay',
  'createSlide', 'updateSlideBackground', 'applyPatch', 'restoreFromSnapshot',
]);

// Old drafts can reach the database after a background copy commits, even
// before the renderer sees its progress event. Resolve only media fields on
// ordinary edits, at the same serialization point as the copy. Explicit
// imports and replacements still select their own source.
export class AdoptedSources {
  private readonly bySource = new Map<string, { copies: Map<string, string>; original: string; current: string }>();
  // Deletion leaves references in the document. Remember the last committed
  // source even after the corresponding asset has left the bin.
  private readonly latest = new Map<string, string>();

  private replace(id: string, src: string): void {
    const previous = this.latest.get(id);
    if (!previous || previous === src) return;
    this.latest.set(id, src);
    // SQLite repoints unlinked content by source, including content shared
    // with a second asset. A linked reference follows only its own asset.
    for (const entry of this.bySource.values()) {
      if (entry.current === previous) entry.current = src;
    }
  }

  committed(method: PersistenceMethodName, args: unknown[], result: unknown): void {
    if (method === 'restoreProjectBackup') {
      this.bySource.clear();
      this.latest.clear();
    }
    if (method === 'applyPatch' || method === 'restoreFromSnapshot') {
      const rows = method === 'applyPatch' ? (args[0] as SnapshotPatch).upserts : args[0] as AppSnapshot;
      for (const asset of rows.mediaAssets ?? []) this.replace(asset.id, asset.src);
    }
    if (method !== 'updateMediaAssetSrc') return;
    const asset = (result as SnapshotPatch).upserts.mediaAssets?.find((row) => row.id === args[0]);
    if (!asset) return;
    this.replace(asset.id, asset.src);
    const options = args[2] as { expectedSrc?: string; preserveMetadata?: boolean } | undefined;
    if (!options?.preserveMetadata || !options.expectedSrc) return;
    if (this.latest.has(asset.id)) {
      for (const earlier of this.bySource.values()) {
        if (earlier.copies.get(asset.id) === options.expectedSrc) earlier.copies.set(asset.id, asset.src);
        if (earlier.original === options.expectedSrc) earlier.original = asset.src;
      }
    }
    this.latest.set(asset.id, asset.src);
    const entry = this.bySource.get(options.expectedSrc) ?? {
      copies: new Map<string, string>(), original: asset.src, current: asset.src,
    };
    entry.copies.set(asset.id, asset.src);
    this.bySource.set(options.expectedSrc, entry);
  }

  prepare(method: PersistenceMethodName, args: unknown[], repository: Pick<CastRepository, 'getMediaAsset'>): void {
    if (method === 'updateMediaAssetSrc') {
      // Capture explicit replacements as well as background copies. A linked
      // draft may still be waiting to save when the asset is replaced.
      const id = args[0];
      const options = args[2] as { preserveMetadata?: boolean } | undefined;
      if (typeof id === 'string' && !options?.preserveMetadata && !this.latest.has(id)) {
        const asset = repository.getMediaAsset(id);
        if (asset) this.latest.set(id, asset.src);
      }
      return;
    }
    if (!this.bySource.size && !this.latest.size) return;
    if (!MEDIA_EDITS.has(method)) return;
    const history = method === 'applyPatch' || method === 'restoreFromSnapshot';
    // The utility process owns the structured clone received from main.
    const visit = (value: unknown, assetRow = false): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item, assetRow);
      } else if (value && typeof value === 'object') {
        const row = value as Record<string, unknown>;
        if (typeof row.src === 'string') {
          const entry = this.bySource.get(row.src);
          const id = assetRow ? row.id : row.mediaAssetId;
          if (entry && typeof id !== 'string') {
            row.src = history ? entry.original : entry.current;
          } else if (typeof id === 'string' && (entry?.copies.has(id) || (!history && this.latest.has(id)))) {
            row.src = history ? entry?.copies.get(id) : this.latest.get(id);
          }
        }
        for (const [key, entry] of Object.entries(row)) visit(entry, key === 'mediaAssets');
      }
    };
    visit(args);
  }
}
