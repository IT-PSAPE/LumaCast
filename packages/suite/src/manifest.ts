// The signed release manifest (ADR-0137). CI writes `suite-manifest.json` into
// every version release and signs the exact file bytes with Ed25519
// (`suite-manifest.json.sig`, base64). This module is only the plain-data
// half: the shape, a strict parser and lookups. Verifying the signature needs
// node:crypto and lives in the Cloud main process.
import { isSuiteAppId } from './registry';
import type { SuiteAppId } from './types';

export const MANIFEST_FILE_NAME = 'suite-manifest.json';
export const MANIFEST_SIGNATURE_FILE_NAME = 'suite-manifest.json.sig';
export const MANIFEST_SCHEMA = 1;
/** A manifest lists a handful of assets; anything bigger is not one. */
export const MANIFEST_MAX_BYTES = 1_000_000;
/** An Ed25519 signature is 64 bytes; its base64 text is 88 characters plus whitespace. */
export const MANIFEST_SIGNATURE_MAX_BYTES = 1_024;

export interface ManifestAsset {
  name: string;
  size: number;
  /** base64-encoded SHA-512 of the asset's bytes, as electron-builder records it. */
  sha512: string;
}

export interface ReleaseManifest {
  schema: typeof MANIFEST_SCHEMA;
  app: SuiteAppId;
  version: string;
  tag: string;
  /** Names the trusted key that signed this manifest (rotation). */
  keyId: string;
  generatedAt: string;
  /** Every release asset except the manifest and its signature. */
  assets: ManifestAsset[];
  /** SHA-512 (base64) of each `latest*.yml` exactly as published in the release. */
  metadata: Record<string, string>;
}

const SHA512_BASE64 = /^[A-Za-z0-9+/]{86}==$/;
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(reason: string): never {
  throw new Error(`Invalid release manifest: ${reason}`);
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.length === 0) fail(`"${key}" must be a non-empty string`);
  return value;
}

function readAsset(value: unknown): ManifestAsset {
  if (!isRecord(value)) fail('an asset entry is not an object');
  const name = readString(value, 'name');
  const size = value.size;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) fail(`asset "${name}" has an invalid size`);
  const sha512 = readString(value, 'sha512');
  if (!SHA512_BASE64.test(sha512)) fail(`asset "${name}" has an invalid sha512`);
  return { name, size, sha512 };
}

/** Parses the manifest text. Throws on anything that is not exactly the documented shape. */
export function parseReleaseManifest(text: string): ReleaseManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail('not valid JSON');
  }
  if (!isRecord(raw)) fail('not an object');
  if (raw.schema !== MANIFEST_SCHEMA) fail(`unsupported schema ${String(raw.schema)}`);
  const app = readString(raw, 'app');
  if (!isSuiteAppId(app)) fail(`unknown app "${app}"`);
  const keyId = readString(raw, 'keyId');
  if (!KEY_ID.test(keyId)) fail('"keyId" is malformed');
  if (!Array.isArray(raw.assets)) fail('"assets" must be an array');
  const assets = raw.assets.map(readAsset);
  const seen = new Set<string>();
  for (const asset of assets) {
    if (seen.has(asset.name)) fail(`asset "${asset.name}" is listed twice`);
    seen.add(asset.name);
  }
  if (!isRecord(raw.metadata)) fail('"metadata" must be an object');
  const metadata: Record<string, string> = {};
  for (const [name, digest] of Object.entries(raw.metadata)) {
    if (typeof digest !== 'string' || !SHA512_BASE64.test(digest)) fail(`metadata "${name}" has an invalid sha512`);
    metadata[name] = digest;
  }
  return {
    schema: MANIFEST_SCHEMA,
    app,
    version: readString(raw, 'version'),
    tag: readString(raw, 'tag'),
    keyId,
    generatedAt: readString(raw, 'generatedAt'),
    assets,
    metadata,
  };
}

/** The listed asset called `name`, or undefined. */
export function manifestAsset(manifest: ReleaseManifest, name: string): ManifestAsset | undefined {
  return manifest.assets.find((asset) => asset.name === name);
}
