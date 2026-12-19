import type { MediaAsset } from '@lumacast/composition';
import type { EnsureMediaDerivativeResult } from '@lumacast/protocol';
import type { PersistenceServiceLike } from '../persistence/persistence-service-proxy';

export type MediaDerivativeRepository = Pick<
  PersistenceServiceLike,
  'getMediaAsset' | 'updateMediaAssetMetadata' | 'buildMediaAssetPatch'
>;

export interface ManifestEntry {
  assetId: string;
  use: 'thumbnail';
  source: string;
  sourceSize: number;
  sourceMtimeMs: number;
  sourceFingerprint: string;
  fileName: string;
}

export interface ManifestDocument {
  entries: Record<string, ManifestEntry>;
}

export interface MediaMetadataUpdate {
  width: number | null;
  height: number | null;
  duration: number | null;
  codec: string | null;
}

export interface ThumbnailBuild {
  bytes: Buffer;
  extension: 'png' | 'jpg';
}

export interface EncodedImageDimensions {
  width: number;
  height: number;
}

export interface SourceDescriptor {
  asset: MediaAsset;
  filePath: string;
  size: number;
  mtimeMs: number;
  sourceFingerprint: string;
  jobKey: string;
}

export interface DerivativeJob {
  jobKey: string;
  assetId: string;
  priority: 'interactive' | 'background';
  runner: () => Promise<EnsureMediaDerivativeResult>;
  resolve: (value: EnsureMediaDerivativeResult) => void;
  reject: (reason?: unknown) => void;
}

export interface BackgroundBatch {
  id: number;
  ids: string[];
  total: number;
  completed: number;
  failed: number;
}

export interface FallbackTokenRecord {
  assetId: string;
  sourceFingerprint: string;
}
export type BackgroundResultKind = 'ready' | 'failed';

export const RETRY_RESULT = Symbol('media-derivative-retry');
export type EnsureDescriptorOutcome = EnsureMediaDerivativeResult | typeof RETRY_RESULT;
