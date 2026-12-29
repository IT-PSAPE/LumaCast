// The manifest gate: decides whether a catalog release, and Cloud's
// own update, is provably the owner's. With no trusted key embedded the gate is
// inactive and everything behaves as before; with at least one key, a release
// without a valid signed manifest is refused (fail closed).
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import {
  MANIFEST_FILE_NAME,
  MANIFEST_MAX_BYTES,
  MANIFEST_SIGNATURE_FILE_NAME,
  MANIFEST_SIGNATURE_MAX_BYTES,
  manifestAsset,
  updateMetadataFileNameFor,
  type AppRelease,
  type HostPlatform,
  type InstallArtifact,
  type ReleaseManifest,
  type UpdateMetadata,
} from '@lumacast/suite';
import type { TrustedManifestKey } from '../trust-keys';
import {
  ReleaseSignatureError,
  artifactFromManifest,
  assertManifestMatchesRelease,
  verifySignedManifest,
} from './manifest-verify';

/** Returns the asset's bytes, or null when the release has no such asset. */
export type FetchReleaseAsset = (release: AppRelease, name: string, maxBytes: number, signal?: AbortSignal) => Promise<Uint8Array | null>;

export interface ReleaseTrust {
  /** True when a trusted key is embedded, so a signed manifest is mandatory. */
  readonly required: boolean;
  /** The release's verified manifest. Throws ReleaseSignatureError. Only meaningful when `required`. */
  verifiedManifest: (release: AppRelease, signal?: AbortSignal) => Promise<ReleaseManifest>;
  /**
   * The artifact to download. Unchanged when no key is embedded; otherwise the
   * artifact as the signed manifest records it, after the metadata file and
   * the artifact have both been checked against that manifest.
   */
  authorizeArtifact: (input: {
    release: AppRelease;
    artifact: InstallArtifact;
    metadata: UpdateMetadata;
    platform: HostPlatform;
    signal?: AbortSignal;
  }) => Promise<InstallArtifact>;
}

export interface ReleaseTrustOptions {
  keys: readonly TrustedManifestKey[];
  fetchAsset: FetchReleaseAsset;
}

export function createReleaseTrust(options: ReleaseTrustOptions): ReleaseTrust {
  const required = options.keys.length > 0;
  // Releases are immutable, so a verified manifest is good for the session.
  const verified = new Map<string, ReleaseManifest>();

  async function verifiedManifest(release: AppRelease, signal?: AbortSignal): Promise<ReleaseManifest> {
    const cached = verified.get(release.tag);
    if (cached) return cached;
    const manifestBytes = await options.fetchAsset(release, MANIFEST_FILE_NAME, MANIFEST_MAX_BYTES, signal);
    const signatureBytes = await options.fetchAsset(release, MANIFEST_SIGNATURE_FILE_NAME, MANIFEST_SIGNATURE_MAX_BYTES, signal);
    if (!manifestBytes || !signatureBytes) throw new ReleaseSignatureError(`${release.tag} has no signed manifest`);
    const manifest = verifySignedManifest(manifestBytes, signatureBytes, options.keys);
    assertManifestMatchesRelease(manifest, release);
    verified.set(release.tag, manifest);
    return manifest;
  }

  return {
    required,
    verifiedManifest,
    async authorizeArtifact({ release, artifact, metadata, platform, signal }) {
      if (!required) return artifact;
      const manifest = await verifiedManifest(release, signal);
      const metadataName = updateMetadataFileNameFor(platform);
      const signedDigest = manifest.metadata[metadataName];
      if (!signedDigest || !metadata.sourceSha512 || signedDigest !== metadata.sourceSha512) {
        throw new ReleaseSignatureError(`${metadataName} does not match the signed manifest`);
      }
      return artifactFromManifest(manifest, artifact);
    },
  };
}

/** The file name an electron-updater file entry refers to (relative name or absolute URL). */
function fileNameOf(url: string): string {
  const withoutQuery = url.split(/[?#]/)[0] ?? url;
  const last = withoutQuery.split('/').pop() ?? withoutQuery;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

async function sha512OfFile(filePath: string): Promise<string> {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('base64');
}

export interface SelfUpdateFile {
  url: string;
  sha512: string;
  size?: number;
}

/** What Cloud's own updater calls before downloading and before installing. */
export interface SelfUpdateTrust {
  readonly required: boolean;
  /** Every file the feed offers must be listed in the version's signed manifest with the same digest. */
  verifyAvailable: (version: string, files: readonly SelfUpdateFile[]) => Promise<void>;
  /** The downloaded file must hash to the signed manifest's digest. */
  verifyDownloaded: (version: string, filePath: string) => Promise<void>;
}

export function createSelfUpdateTrust(options: {
  trust: ReleaseTrust;
  releaseFor: (version: string) => Promise<AppRelease | undefined>;
}): SelfUpdateTrust {
  async function manifestFor(version: string): Promise<ReleaseManifest> {
    const release = await options.releaseFor(version);
    if (!release) throw new ReleaseSignatureError(`LumaCloud ${version} is not in the release catalog`);
    return options.trust.verifiedManifest(release);
  }

  return {
    required: options.trust.required,
    async verifyAvailable(version, files) {
      if (!options.trust.required) return;
      const manifest = await manifestFor(version);
      if (files.length === 0) throw new ReleaseSignatureError('the update feed lists no files');
      for (const file of files) {
        const name = fileNameOf(file.url);
        const signed = manifestAsset(manifest, name);
        if (!signed) throw new ReleaseSignatureError(`${name} is not listed in the signed manifest`);
        if (signed.sha512 !== file.sha512 || (file.size !== undefined && signed.size !== file.size)) {
          throw new ReleaseSignatureError(`${name} does not match the signed manifest`);
        }
      }
    },
    async verifyDownloaded(version, filePath) {
      if (!options.trust.required) return;
      const manifest = await manifestFor(version);
      const name = path.basename(filePath);
      const signed = manifestAsset(manifest, name);
      if (!signed) throw new ReleaseSignatureError(`${name} is not listed in the signed manifest`);
      if ((await sha512OfFile(filePath)) !== signed.sha512) throw new ReleaseSignatureError(`${name} does not match the signed manifest`);
    },
  };
}
