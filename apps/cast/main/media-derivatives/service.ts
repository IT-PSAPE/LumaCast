import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { nativeImage } from 'electron';
import type { MediaAsset } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { EnsureMediaDerivativeResult, MediaDerivativeProgress } from '@lumacast/protocol';
import { resolveLocalMediaSourcePath } from '../media-source-path';
import {
  MAX_FALLBACK_DERIVATIVE_BYTES,
  MAX_FALLBACK_OUTPUT_BYTES,
  MAX_FALLBACK_TOKEN_COUNT,
  MAX_SOURCE_RACE_RETRIES,
  THUMB_MAX_HEIGHT,
  THUMB_MAX_WIDTH,
} from './constants';
import { DerivativeScheduler, uploadJobKey } from './derivative-scheduler';
import { fitWithinBounds, validateEncodedImageForNativeDecode } from './image-probe';
import { ManifestStore, createSourceFingerprint } from './manifest-store';
import { attachDerivativesToResult } from './result-attachment';
import { buildThumbnail, probeMetadata } from './thumbnail-builder';
import {
  RETRY_RESULT,
  type EnsureDescriptorOutcome,
  type FallbackTokenRecord,
  type MediaDerivativeRepository,
  type SourceDescriptor,
} from './types';

export class MediaDerivativeService {
  readonly thumbsDir: string;
  readonly manifestPath: string;
  #repo: MediaDerivativeRepository;
  #store: ManifestStore;
  #scheduler: DerivativeScheduler;
  #fallbackTokens = new Map<string, FallbackTokenRecord>();

  constructor(repo: MediaDerivativeRepository, userDataPath: string) {
    this.#repo = repo;
    this.#store = new ManifestStore(userDataPath);
    this.thumbsDir = this.#store.thumbsDir;
    this.manifestPath = this.#store.manifestPath;
    this.#scheduler = new DerivativeScheduler((assetId) => this.runEnsure(assetId));
  }

  onProgress(listener: (progress: MediaDerivativeProgress) => void): () => void {
    return this.#scheduler.onProgress(listener);
  }

  attachToResult(result: unknown): unknown {
    return attachDerivativesToResult(result, (asset) => this.attachToAsset(asset));
  }

  /** Lets running work finish and drops the rest, so the repository beneath can change. */
  async pause(): Promise<void> {
    await this.#scheduler.pause();
    this.flush();
  }

  /** Saves the thumbnails made a moment ago, for a caller that is about to stop. */
  flush(): void {
    try {
      this.#store.flush();
    } catch (error) {
      console.error('[MediaDerivatives] Failed to save thumbnail cache manifest', error);
    }
  }

  resume(): void {
    this.#scheduler.resume();
  }

  schedule(assetId: string): void {
    this.scheduleBatch([assetId]);
  }

  scheduleBatch(assetIds: readonly string[]): void {
    this.#scheduler.scheduleBatch(assetIds);
  }

  /** The assets still missing a thumbnail or their details, or whose file has changed since. */
  async unfinished(assets: readonly MediaAsset[]): Promise<Id[]> {
    const ids: Id[] = [];
    for (const asset of assets) if (!await this.isFinished(asset)) ids.push(asset.id);
    return ids;
  }

  async ensure(assetId: string): Promise<EnsureMediaDerivativeResult> {
    this.#scheduler.dequeueBackgroundAsset(assetId);
    return this.#scheduler.enqueueEnsure(assetId, 'interactive');
  }

  async uploadFallback(
    assetId: string,
    generationToken: string,
    sourceFingerprint: string,
    bytes: Uint8Array,
  ): Promise<EnsureMediaDerivativeResult> {
    validateEncodedImageForNativeDecode(bytes, MAX_FALLBACK_DERIVATIVE_BYTES);
    return this.#scheduler.enqueueInteractiveJob(
      uploadJobKey(generationToken),
      assetId,
      () => this.runFallbackUpload(assetId, generationToken, sourceFingerprint, bytes),
    );
  }

  invalidate(assetId: string): void {
    this.invalidateMany([assetId]);
  }

  invalidateMany(assetIds: readonly string[]): void {
    const uniqueIds = [...new Set(assetIds.filter((assetId) => typeof assetId === 'string' && assetId.length > 0))];
    if (uniqueIds.length === 0) return;
    const removedFileNames: string[] = [];
    let manifestChanged = false;
    for (const assetId of uniqueIds) {
      this.#scheduler.dequeueBackgroundAsset(assetId);
      this.#scheduler.completeBackgroundAsset(assetId, 'failed');
      const entry = this.#store.getEntry(assetId);
      if (!this.#store.hasEntry(assetId)) continue;
      this.#store.deleteEntry(assetId);
      manifestChanged = true;
      if (entry?.fileName) removedFileNames.push(entry.fileName);
    }
    if (manifestChanged) {
      try {
        this.#store.writeManifest();
      } catch (error) {
        // The database change has already committed. A rebuildable cache must
        // never prevent its patch from reaching the renderer.
        console.error('[MediaDerivatives] Failed to save thumbnail cache manifest', error);
      }
    }
    for (const fileName of removedFileNames) {
      this.#store.revokeStaleThumbnailGrant(fileName, null);
      this.#store.removeFileBestEffort(path.join(this.thumbsDir, fileName));
    }
  }

  private async runEnsure(assetId: string): Promise<EnsureMediaDerivativeResult> {
    for (let attempt = 0; attempt < MAX_SOURCE_RACE_RETRIES; attempt += 1) {
      const descriptor = await this.describeCurrentSource(assetId);
      if (!descriptor) return { assetId, status: 'missing' };
      const result = await this.ensureDescriptor(descriptor);
      if (result !== RETRY_RESULT) return result;
      await Promise.resolve();
    }
    return { assetId, status: 'failed' };
  }

  private async runFallbackUpload(
    assetId: string,
    generationToken: string,
    sourceFingerprint: string,
    bytes: Uint8Array,
  ): Promise<EnsureMediaDerivativeResult> {
    const tokenRecord = this.#fallbackTokens.get(generationToken);
    if (!tokenRecord || tokenRecord.assetId !== assetId || tokenRecord.sourceFingerprint !== sourceFingerprint) {
      throw new Error('Stale media derivative fallback token');
    }

    const descriptor = await this.describeCurrentSource(assetId);
    if (!descriptor) return { assetId, status: 'missing' };
    if (descriptor.sourceFingerprint !== sourceFingerprint) {
      throw new Error('Stale media derivative fallback fingerprint');
    }

    const decoded = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (decoded.isEmpty()) throw new Error('Fallback derivative is not a decodable native image');

    const targetSize = fitWithinBounds(...(() => {
      const { width, height } = decoded.getSize();
      return [width || THUMB_MAX_WIDTH, height || THUMB_MAX_HEIGHT] as const;
    })());
    const output = decoded.resize({ ...targetSize, quality: 'good' }).toPNG();
    if (output.byteLength > MAX_FALLBACK_OUTPUT_BYTES) {
      throw new Error(`Fallback derivative output exceeds ${MAX_FALLBACK_OUTPUT_BYTES} bytes`);
    }

    const current = await this.revalidateDescriptor(descriptor);
    if (!current) throw new Error('Stale media derivative fallback fingerprint');

    const previousEntry = this.#store.getEntry(current.asset.id);
    const nextFileName = `${current.sourceFingerprint}.png`;
    this.#store.writeThumbnailFile(nextFileName, output);
    this.#store.writeEntry(current, nextFileName);
    this.#store.revokeStaleThumbnailGrant(previousEntry?.fileName ?? null, nextFileName);
    if (previousEntry?.fileName && previousEntry.fileName !== nextFileName) {
      this.#store.removeFileBestEffort(path.join(this.thumbsDir, previousEntry.fileName));
    }
    this.#fallbackTokens.delete(generationToken);
    const patch = await this.#repo.buildMediaAssetPatch(assetId);
    return { assetId, status: 'ready', patch };
  }

  private async ensureDescriptor(descriptor: SourceDescriptor): Promise<EnsureDescriptorOutcome> {
    const metadata = await probeMetadata(descriptor);
    const afterMetadata = await this.revalidateDescriptor(descriptor);
    if (!afterMetadata) return RETRY_RESULT;

    const metadataPatch = await this.#repo.updateMediaAssetMetadata(
      afterMetadata.asset.id,
      afterMetadata.asset.src,
      metadata,
    );
    const afterMetadataPatch = await this.revalidateDescriptor(afterMetadata);
    if (!afterMetadataPatch) return RETRY_RESULT;
    if (metadataPatch) this.#scheduler.emitProgress(metadataPatch);

    const existing = await this.validateCurrentThumbnail(afterMetadataPatch);
    if (existing) {
      const afterExistingCheck = await this.revalidateDescriptor(afterMetadataPatch);
      if (!afterExistingCheck) return RETRY_RESULT;
      return {
        assetId: descriptor.asset.id,
        status: 'ready',
        patch: metadataPatch ?? await this.#repo.buildMediaAssetPatch(afterExistingCheck.asset.id),
      };
    }

    const built = await buildThumbnail(afterMetadataPatch);
    const afterBuild = await this.revalidateDescriptor(afterMetadataPatch);
    if (!afterBuild) return RETRY_RESULT;

    if (built === 'needs-upload') {
      const generationToken = this.mintFallbackToken(afterBuild.asset.id, afterBuild.sourceFingerprint);
      return {
        assetId: descriptor.asset.id,
        status: 'needs-upload',
        patch: metadataPatch ?? undefined,
        generationToken,
        sourceFingerprint: afterBuild.sourceFingerprint,
      };
    }
    if (built === null) {
      return {
        assetId: descriptor.asset.id,
        status: 'ready',
        patch: metadataPatch ?? await this.#repo.buildMediaAssetPatch(afterBuild.asset.id),
      };
    }

    const previousEntry = this.#store.getEntry(afterBuild.asset.id);
    const fileName = `${afterBuild.sourceFingerprint}.${built.extension}`;
    this.#store.writeThumbnailFile(fileName, built.bytes);
    this.#store.writeEntry(afterBuild, fileName);
    this.#store.revokeStaleThumbnailGrant(previousEntry?.fileName ?? null, fileName);
    if (previousEntry?.fileName && previousEntry.fileName !== fileName) {
      this.#store.removeFileBestEffort(path.join(this.thumbsDir, previousEntry.fileName));
    }

    return {
      assetId: descriptor.asset.id,
      status: 'ready',
      patch: metadataPatch ?? await this.#repo.buildMediaAssetPatch(afterBuild.asset.id),
    };
  }

  private attachToAsset(asset: MediaAsset): MediaAsset {
    const entry = this.#store.getEntry(asset.id);
    if (!entry || entry.source !== asset.src) {
      return asset.thumbnailSrc ? { ...asset, thumbnailSrc: null } : asset;
    }
    const thumbnailPath = path.join(this.thumbsDir, entry.fileName);
    return asset.thumbnailSrc === thumbnailPath ? asset : { ...asset, thumbnailSrc: thumbnailPath };
  }

  private async isFinished(asset: MediaAsset): Promise<boolean> {
    const entry = this.#store.getEntry(asset.id);
    if (!entry || (asset.width ?? asset.duration ?? asset.codec ?? null) === null) return false;
    const source = await this.describeSource(asset);
    if (source?.sourceFingerprint !== entry.sourceFingerprint) return false;
    const thumbnail = await fs.promises.stat(path.join(this.thumbsDir, entry.fileName)).catch(() => null);
    return thumbnail !== null && thumbnail.isFile() && thumbnail.size > 0;
  }

  private async validateCurrentThumbnail(descriptor: SourceDescriptor): Promise<string | null> {
    const entry = this.#store.getEntry(descriptor.asset.id);
    if (!entry) return null;
    if (
      entry.source !== descriptor.asset.src
      || entry.sourceSize !== descriptor.size
      || entry.sourceMtimeMs !== descriptor.mtimeMs
      || entry.sourceFingerprint !== descriptor.sourceFingerprint
    ) {
      this.invalidate(descriptor.asset.id);
      return null;
    }

    const filePath = path.join(this.thumbsDir, entry.fileName);
    try {
      const stats = await fs.promises.stat(filePath);
      if (!stats.isFile()) throw new Error('thumbnail missing');
    } catch {
      this.invalidate(descriptor.asset.id);
      return null;
    }

    const decoded = nativeImage.createFromPath(filePath);
    if (decoded.isEmpty()) {
      this.invalidate(descriptor.asset.id);
      return null;
    }
    return filePath;
  }

  private async describeCurrentSource(assetId: string): Promise<SourceDescriptor | null> {
    const asset = await this.#repo.getMediaAsset(assetId);
    return asset ? this.describeSource(asset) : null;
  }

  private async describeSource(asset: MediaAsset): Promise<SourceDescriptor | null> {
    const filePath = resolveLocalMediaSourcePath(asset.src);
    if (!filePath) return null;
    try {
      const stats = await fs.promises.stat(filePath);
      if (!stats.isFile()) return null;
      const sourceFingerprint = createSourceFingerprint(asset.id, asset.src, stats.size, stats.mtimeMs);
      return {
        asset,
        filePath,
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        sourceFingerprint,
        jobKey: `${asset.id}\0${sourceFingerprint}`,
      };
    } catch {
      return null;
    }
  }

  private async revalidateDescriptor(descriptor: SourceDescriptor): Promise<SourceDescriptor | null> {
    const current = await this.describeCurrentSource(descriptor.asset.id);
    if (!current) return null;
    return current.sourceFingerprint === descriptor.sourceFingerprint ? current : null;
  }

  private mintFallbackToken(assetId: string, sourceFingerprint: string): string {
    const token = randomBytes(16).toString('hex');
    this.#fallbackTokens.set(token, { assetId, sourceFingerprint });
    while (this.#fallbackTokens.size > MAX_FALLBACK_TOKEN_COUNT) {
      const oldest = this.#fallbackTokens.keys().next().value;
      if (typeof oldest !== 'string') break;
      this.#fallbackTokens.delete(oldest);
    }
    return token;
  }
}
