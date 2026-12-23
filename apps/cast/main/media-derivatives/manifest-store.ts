import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { revokeManagedMediaSource } from '../media-capability';
import {
  MANIFEST_SAVE_INTERVAL_MS,
  MAX_MANIFEST_BYTES,
  SOURCE_FINGERPRINT_PATTERN,
  THUMB_ALLOWED_EXTENSIONS,
  THUMB_DIR_NAME,
  THUMB_FILENAME_PATTERN,
  THUMB_MANIFEST_NAME,
} from './constants';
import type { ManifestDocument, ManifestEntry, SourceDescriptor } from './types';

function thumbKey(assetId: string): string {
  return `${assetId}:thumbnail`;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeFileName(fileName: string): boolean {
  return THUMB_FILENAME_PATTERN.test(fileName) && THUMB_ALLOWED_EXTENSIONS.has(path.extname(fileName).slice(1).toLowerCase());
}

function isValidSourceFingerprint(value: string): boolean {
  return SOURCE_FINGERPRINT_PATTERN.test(value);
}

export function createSourceFingerprint(assetId: string, source: string, size: number, mtimeMs: number): string {
  return createHash('sha1').update(`${assetId}\0thumbnail\0${source}\0${size}\0${mtimeMs}`).digest('hex');
}

/** On-disk thumbnail cache: the manifest document plus the thumbnail files it indexes. */
export class ManifestStore {
  readonly thumbsDir: string;
  readonly manifestPath: string;
  #manifest: ManifestDocument;
  #savedAt = Number.NEGATIVE_INFINITY;
  #saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(userDataPath: string) {
    this.thumbsDir = path.join(userDataPath, THUMB_DIR_NAME);
    this.manifestPath = path.join(this.thumbsDir, THUMB_MANIFEST_NAME);
    this.ensureThumbsDir();
    this.#manifest = this.readManifest();
  }

  hasEntry(assetId: string): boolean {
    return Object.hasOwn(this.#manifest.entries, thumbKey(assetId));
  }

  deleteEntry(assetId: string): void {
    delete this.#manifest.entries[thumbKey(assetId)];
  }

  getEntry(assetId: string): ManifestEntry | null {
    const entry = this.#manifest.entries[thumbKey(assetId)];
    if (!entry) return null;
    if (!isSafeFileName(entry.fileName) || !isValidSourceFingerprint(entry.sourceFingerprint)) return null;
    if (path.parse(entry.fileName).name !== entry.sourceFingerprint) return null;
    const resolved = path.resolve(this.thumbsDir, entry.fileName);
    if (!resolved.startsWith(path.resolve(this.thumbsDir) + path.sep)) return null;
    return entry;
  }

  ensureThumbsDir(): void {
    fs.mkdirSync(this.thumbsDir, { recursive: true });
  }

  writeThumbnailFile(fileName: string, bytes: Buffer): string {
    this.ensureThumbsDir();
    const targetPath = path.join(this.thumbsDir, path.basename(fileName));
    const tempPath = `${targetPath}.tmp`;
    fs.writeFileSync(tempPath, bytes);
    fs.renameSync(tempPath, targetPath);
    return targetPath;
  }

  writeEntry(descriptor: SourceDescriptor, fileName: string): void {
    this.#manifest.entries[thumbKey(descriptor.asset.id)] = {
      assetId: descriptor.asset.id,
      use: 'thumbnail',
      source: descriptor.asset.src,
      sourceSize: descriptor.size,
      sourceMtimeMs: descriptor.mtimeMs,
      sourceFingerprint: descriptor.sourceFingerprint,
      fileName: path.basename(fileName),
    };
    this.saveSoon();
  }

  /**
   * A save writes every entry, so a run of new thumbnails shares one. Stopping before
   * it lands costs only those thumbnails, which are then made again.
   */
  private saveSoon(): void {
    if (this.#saveTimer) return;
    const wait = this.#savedAt + MANIFEST_SAVE_INTERVAL_MS - performance.now();
    if (wait <= 0) {
      this.writeManifest();
      return;
    }
    this.#saveTimer = setTimeout(() => {
      try {
        this.writeManifest();
      } catch (error) {
        console.error('[MediaDerivatives] Failed to save thumbnail cache manifest', error);
      }
    }, wait);
  }

  /** Writes the entries still waiting for their save. */
  flush(): void {
    if (this.#saveTimer) this.writeManifest();
  }

  private readManifest(): ManifestDocument {
    try {
      if (fs.existsSync(this.manifestPath) && fs.statSync(this.manifestPath).size > MAX_MANIFEST_BYTES) {
        this.quarantineManifest();
        return { entries: {} };
      }
      const raw = fs.readFileSync(this.manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      return this.validateManifestDocument(parsed);
    } catch {
      this.quarantineManifest();
      return { entries: {} };
    }
  }

  private validateManifestDocument(parsed: unknown): ManifestDocument {
    if (!isPlainObject(parsed) || !isPlainObject(parsed.entries)) {
      this.quarantineManifest();
      return { entries: {} };
    }
    const entries: Record<string, ManifestEntry> = {};
    for (const [key, value] of Object.entries(parsed.entries)) {
      if (!isPlainObject(value)) {
        this.quarantineManifest();
        return { entries: {} };
      }
      const {
        assetId,
        use,
        source,
        sourceSize,
        sourceMtimeMs,
        sourceFingerprint,
        fileName,
      } = value;
      if (
        typeof key !== 'string'
        || typeof assetId !== 'string'
        || use !== 'thumbnail'
        || typeof source !== 'string'
        || typeof sourceSize !== 'number'
        || typeof sourceMtimeMs !== 'number'
        || typeof sourceFingerprint !== 'string'
        || typeof fileName !== 'string'
        || key !== thumbKey(assetId)
        || !isSafeFileName(fileName)
        || !isValidSourceFingerprint(sourceFingerprint)
        || path.parse(fileName).name !== sourceFingerprint
      ) {
        this.quarantineManifest();
        return { entries: {} };
      }
      const resolved = path.resolve(this.thumbsDir, fileName);
      if (!resolved.startsWith(path.resolve(this.thumbsDir) + path.sep)) {
        this.quarantineManifest();
        return { entries: {} };
      }
      entries[key] = {
        assetId,
        use,
        source,
        sourceSize,
        sourceMtimeMs,
        sourceFingerprint,
        fileName: path.basename(fileName),
      };
    }
    return { entries };
  }

  private quarantineManifest(): void {
    try {
      if (!fs.existsSync(this.manifestPath)) return;
      this.ensureThumbsDir();
      const quarantined = `${this.manifestPath}.invalid-${Date.now()}`;
      fs.renameSync(this.manifestPath, quarantined);
    } catch {
      // best-effort quarantine only
    }
  }

  writeManifest(): void {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    this.ensureThumbsDir();
    const tempPath = `${this.manifestPath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(this.#manifest), 'utf8');
    fs.renameSync(tempPath, this.manifestPath);
    this.#savedAt = performance.now();
  }

  removeFileBestEffort(filePath: string): void {
    try {
      this.ensureThumbsDir();
      fs.rmSync(filePath, { force: true });
    } catch {
      // rebuildable cache only
    }
  }

  revokeStaleThumbnailGrant(previousFileName: string | null, nextFileName: string | null): void {
    if (!previousFileName || previousFileName === nextFileName) return;
    revokeManagedMediaSource(path.join(this.thumbsDir, previousFileName), 'image');
  }
}
