export const MANIFEST_FILE_NAME: string;
export const MANIFEST_SIGNATURE_FILE_NAME: string;
export const MANIFEST_SCHEMA: 1;

export interface ManifestAssetRecord { name: string; size: number; sha512: string }
export interface ManifestRecord {
  schema: 1;
  app: string;
  version: string;
  tag: string;
  keyId: string;
  generatedAt: string;
  assets: ManifestAssetRecord[];
  metadata: Record<string, string>;
}

export function sha512Base64OfFile(filePath: string): string;
export function publicKeyBase64(key: string | Buffer): string;
export function keyIdFor(key: string | Buffer): string;
export function listReleaseAssets(directory: string): string[];
export function buildManifest(input: { app: string; version: string; tag: string; keyId: string; directory: string; now?: Date }): ManifestRecord;
export function signManifestBytes(bytes: Uint8Array, privateKeyPem: string): string;
export function verifyManifestBytes(bytes: Uint8Array, signatureBase64: string, publicKeyB64: string): boolean;
export function writeSignedManifest(input: { app: string; version: string; tag: string; directory: string; privateKeyPem: string; now?: Date }): { manifest: ManifestRecord; keyId: string; assets: number };
