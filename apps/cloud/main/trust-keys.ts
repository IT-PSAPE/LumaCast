// The public keys LumaCloud trusts to sign release manifests (ADR-0137).
//
// `publicKey` is the Ed25519 SPKI DER, base64 (44 characters), exactly as
// `node tool/release/generate-manifest-key.mjs` prints it; `id` names the key
// inside each manifest so keys can rotate: add the new key next to the old
// one, release signed with the new key, and remove the old entry once no
// supported release is signed with it.
//
// While this list is EMPTY (today) Cloud does not require a manifest and
// installs behave as before. The moment one key is listed, every catalog
// install and update, and Cloud's own update, must carry a valid signature.
export interface TrustedManifestKey {
  id: string;
  publicKey: string;
}

export const TRUSTED_MANIFEST_KEYS: readonly TrustedManifestKey[] = [
  // { id: '<key id>', publicKey: '<base64 SPKI DER>' },
];
