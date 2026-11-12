// Signed release manifest: building, signing and verifying (ADR-0137).
//
// CI writes `suite-manifest.json` next to a version release's assets and signs
// the exact bytes with Ed25519 (node:crypto, no dependencies), producing
// `suite-manifest.json.sig` (base64 of the 64-byte signature). LumaCloud embeds
// the matching public key(s) and refuses to install a release whose manifest
// signature is missing or invalid. The format is parsed by
// `parseReleaseManifest` in packages/suite; keep both in step.

import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MANIFEST_FILE_NAME = 'suite-manifest.json';
export const MANIFEST_SIGNATURE_FILE_NAME = 'suite-manifest.json.sig';
export const MANIFEST_SCHEMA = 1;

const METADATA_FILE = /^latest.*\.yml$/;

/** SHA-512 of a file, base64, streamed (installers are large). */
export function sha512Base64OfFile(filePath) {
  const hash = createHash('sha512');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('base64');
}

/** The SPKI DER, base64, of the public half of an Ed25519 key. This is what the trust-keys file embeds. */
export function publicKeyBase64(key) {
  const publicKey = createPublicKey(key);
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('The manifest signing key must be an Ed25519 key.');
  return publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
}

/** A short, stable id derived from the public key, so the id cannot drift from the key. */
export function keyIdFor(key) {
  return createHash('sha256').update(Buffer.from(publicKeyBase64(key), 'base64')).digest('hex').slice(0, 16);
}

/** Lists a release directory's assets, excluding the manifest and its signature. */
export function listReleaseAssets(directory) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== MANIFEST_FILE_NAME && entry.name !== MANIFEST_SIGNATURE_FILE_NAME)
    .map((entry) => entry.name)
    .sort();
}

/**
 * The manifest object for the assets in `directory`. Throws when the release
 * carries no updater metadata, since Cloud could not install it anyway.
 */
export function buildManifest({ app, version, tag, keyId, directory, now = new Date() }) {
  const assets = listReleaseAssets(directory).map((name) => {
    const file = path.join(directory, name);
    return { name, size: fs.statSync(file).size, sha512: sha512Base64OfFile(file) };
  });
  const metadata = Object.fromEntries(assets.filter((asset) => METADATA_FILE.test(asset.name)).map((asset) => [asset.name, asset.sha512]));
  if (Object.keys(metadata).length === 0) throw new Error(`No latest*.yml updater metadata in ${directory}; refusing to sign an empty manifest.`);
  return { schema: MANIFEST_SCHEMA, app, version, tag, keyId, generatedAt: now.toISOString(), assets, metadata };
}

/** Signs exact bytes; returns the base64 text stored in the `.sig` file. */
export function signManifestBytes(bytes, privateKeyPem) {
  return sign(null, bytes, createPrivateKey(privateKeyPem)).toString('base64');
}

/** True when `signatureBase64` is a valid Ed25519 signature of `bytes` under `publicKeyB64` (SPKI DER, base64). */
export function verifyManifestBytes(bytes, signatureBase64, publicKeyB64) {
  const key = createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
  return verify(null, bytes, key, Buffer.from(signatureBase64.trim(), 'base64'));
}

/**
 * Writes `suite-manifest.json` and `suite-manifest.json.sig` into `directory`.
 * The signature is checked against the derived public key before returning, so
 * a corrupt key can never publish an unverifiable manifest.
 */
export function writeSignedManifest({ app, version, tag, directory, privateKeyPem, now }) {
  const keyId = keyIdFor(privateKeyPem);
  const manifest = buildManifest({ app, version, tag, keyId, directory, now });
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const signature = signManifestBytes(bytes, privateKeyPem);
  if (!verifyManifestBytes(bytes, signature, publicKeyBase64(privateKeyPem))) throw new Error('The fresh signature did not verify; refusing to publish it.');
  fs.writeFileSync(path.join(directory, MANIFEST_FILE_NAME), bytes);
  fs.writeFileSync(path.join(directory, MANIFEST_SIGNATURE_FILE_NAME), `${signature}\n`);
  return { manifest, keyId, assets: manifest.assets.length };
}
