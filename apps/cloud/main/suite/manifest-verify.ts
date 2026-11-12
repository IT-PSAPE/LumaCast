// Verifies a release manifest's Ed25519 signature against the embedded trusted
// keys (ADR-0137). Pure node:crypto; no network. The manifest is attacker
// controllable until this passes, so the only thing read from it before
// verification is its `keyId`, used to pick which trusted key to check against.
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import {
  MANIFEST_MAX_BYTES,
  MANIFEST_SIGNATURE_MAX_BYTES,
  manifestAsset,
  parseReleaseManifest,
  type AppRelease,
  type InstallArtifact,
  type ReleaseManifest,
} from '@lumacast/suite';
import type { TrustedManifestKey } from '../trust-keys';

/** Raised for every "this release is not provably the owner's" outcome; the queue maps `code` to a failure cause. */
export class ReleaseSignatureError extends Error {
  readonly code = 'signature';
  constructor(detail: string) {
    super(`Release signature missing or invalid: ${detail}`);
    this.name = 'ReleaseSignatureError';
  }
}

function keyObject(key: TrustedManifestKey): KeyObject {
  return createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' });
}

/**
 * Checks `signatureBase64` over the exact `manifestBytes` with the trusted key
 * the manifest names, then parses the manifest. Throws ReleaseSignatureError.
 */
export function verifySignedManifest(
  manifestBytes: Uint8Array,
  signatureBytes: Uint8Array,
  keys: readonly TrustedManifestKey[],
): ReleaseManifest {
  if (manifestBytes.byteLength > MANIFEST_MAX_BYTES) throw new ReleaseSignatureError('the manifest is too large');
  if (signatureBytes.byteLength > MANIFEST_SIGNATURE_MAX_BYTES) throw new ReleaseSignatureError('the signature file is too large');

  let claimed: ReleaseManifest;
  try {
    claimed = parseReleaseManifest(Buffer.from(manifestBytes).toString('utf8'));
  } catch (error) {
    throw new ReleaseSignatureError(error instanceof Error ? error.message : 'the manifest could not be read');
  }
  const trusted = keys.find((key) => key.id === claimed.keyId);
  if (!trusted) throw new ReleaseSignatureError(`it was signed with key "${claimed.keyId}", which this version of LumaCloud does not trust`);

  const signature = Buffer.from(Buffer.from(signatureBytes).toString('utf8').trim(), 'base64');
  const valid = (() => {
    try {
      return signature.byteLength === 64 && verify(null, manifestBytes, keyObject(trusted), signature);
    } catch {
      return false;
    }
  })();
  if (!valid) throw new ReleaseSignatureError('the manifest signature does not verify');
  return claimed;
}

/** The signed manifest must be this release's own: same app, version and tag. */
export function assertManifestMatchesRelease(manifest: ReleaseManifest, release: AppRelease): void {
  if (manifest.app !== release.app || manifest.version !== release.version || manifest.tag !== release.tag) {
    throw new ReleaseSignatureError(`the signed manifest is for ${manifest.tag}, not ${release.tag}`);
  }
}

/**
 * The artifact exactly as the signed manifest records it. Any disagreement
 * between the manifest and `latest*.yml` (name, size or SHA-512) is refused:
 * the signature, not the unauthenticated YAML, decides what bytes are accepted.
 */
export function artifactFromManifest(manifest: ReleaseManifest, artifact: InstallArtifact): InstallArtifact {
  const signed = manifestAsset(manifest, artifact.name);
  if (!signed) throw new ReleaseSignatureError(`${artifact.name} is not listed in the signed manifest`);
  if (signed.size !== artifact.size || signed.sha512 !== artifact.sha512) {
    throw new ReleaseSignatureError(`${artifact.name} does not match the signed manifest`);
  }
  return { ...artifact, size: signed.size, sha512: signed.sha512 };
}
