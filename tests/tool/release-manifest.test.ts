import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseReleaseManifest } from '@lumacast/suite';
import { verifySignedManifest } from '../../apps/cloud/main/suite/manifest-verify';
import {
  MANIFEST_FILE_NAME,
  MANIFEST_SIGNATURE_FILE_NAME,
  buildManifest,
  keyIdFor,
  publicKeyBase64,
  signManifestBytes,
  verifyManifestBytes,
  writeSignedManifest,
} from '../../tool/release/manifest.mjs';
import { run as signRelease } from '../../tool/release/sign-manifest.mjs';
import { generateManifestKey, instructions } from '../../tool/release/generate-manifest-key.mjs';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-manifest-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const pem = () => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

function releaseDir(): string {
  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets);
  fs.writeFileSync(path.join(assets, 'LumaCast-1.2.0-arm64-mac.zip'), 'zip-bytes');
  fs.writeFileSync(path.join(assets, 'LumaCast-1.2.0-arm64-mac.zip.blockmap'), 'blockmap');
  fs.writeFileSync(path.join(assets, 'latest-mac.yml'), 'version: 1.2.0\n');
  return assets;
}

describe('release manifest', () => {
  it('lists every asset with size and SHA-512, plus the latest*.yml digests, excluding itself', () => {
    const assets = releaseDir();
    fs.writeFileSync(path.join(assets, MANIFEST_FILE_NAME), 'stale');
    fs.writeFileSync(path.join(assets, MANIFEST_SIGNATURE_FILE_NAME), 'stale');
    const manifest = buildManifest({ app: 'cast', version: '1.2.0', tag: 'cast-v1.2.0', keyId: 'k', directory: assets, now: new Date('2026-11-12T00:00:00Z') });
    expect(manifest.assets.map((asset) => asset.name)).toEqual(['LumaCast-1.2.0-arm64-mac.zip', 'LumaCast-1.2.0-arm64-mac.zip.blockmap', 'latest-mac.yml']);
    expect(manifest.assets[0]).toMatchObject({ size: 9 });
    expect(manifest.metadata['latest-mac.yml']).toBe(manifest.assets[2]!.sha512);
    expect(manifest.generatedAt).toBe('2026-11-12T00:00:00.000Z');
  });

  it('refuses to sign a release with no updater metadata', () => {
    const assets = path.join(dir, 'empty');
    fs.mkdirSync(assets);
    fs.writeFileSync(path.join(assets, 'x.zip'), 'x');
    expect(() => buildManifest({ app: 'cast', version: '1', tag: 't', keyId: 'k', directory: assets })).toThrow(/latest\*\.yml/);
  });

  it('writes a manifest and signature that Cloud accepts (CI signer and Cloud verifier agree)', () => {
    const assets = releaseDir();
    const key = pem();
    const { keyId } = writeSignedManifest({ app: 'cast', version: '1.2.0', tag: 'cast-v1.2.0', directory: assets, privateKeyPem: key });
    const bytes = fs.readFileSync(path.join(assets, MANIFEST_FILE_NAME));
    const signature = fs.readFileSync(path.join(assets, MANIFEST_SIGNATURE_FILE_NAME));
    expect(parseReleaseManifest(bytes.toString()).keyId).toBe(keyId);
    expect(keyId).toBe(keyIdFor(key));
    const verified = verifySignedManifest(bytes, signature, [{ id: keyId, publicKey: publicKeyBase64(key) }]);
    expect(verified.assets).toHaveLength(3);
  });

  it('produces signatures that fail for another key or altered bytes', () => {
    const key = pem();
    const bytes = Buffer.from('manifest');
    const signature = signManifestBytes(bytes, key);
    expect(verifyManifestBytes(bytes, signature, publicKeyBase64(key))).toBe(true);
    expect(verifyManifestBytes(Buffer.from('manifest!'), signature, publicKeyBase64(key))).toBe(false);
    expect(verifyManifestBytes(bytes, signature, publicKeyBase64(pem()))).toBe(false);
  });

  it('rejects a non-Ed25519 key', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    expect(() => publicKeyBase64(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string)).toThrow(/Ed25519/);
  });
});

describe('sign-manifest CI step', () => {
  const args = (assets: string) => ['--app', 'cast', '--version', '1.2.0', '--tag', 'cast-v1.2.0', '--dir', assets];
  const quiet = { log: () => undefined } as unknown as Console;

  it('warns and publishes without a manifest when the signing secret is missing (owner policy)', () => {
    const assets = releaseDir();
    const messages: string[] = [];
    const result = signRelease(args(assets), {}, { log: (message: string) => messages.push(message) } as unknown as Console);
    expect(result).toEqual({ signed: false });
    expect(messages[0]).toMatch(/^::warning/);
    expect(fs.existsSync(path.join(assets, MANIFEST_FILE_NAME))).toBe(false);
  });

  it('treats a blank secret as missing', () => {
    expect(signRelease(args(releaseDir()), { SUITE_MANIFEST_SIGNING_KEY: '  \n' }, quiet)).toEqual({ signed: false });
  });

  it('signs when the secret is present', () => {
    const assets = releaseDir();
    const result = signRelease(args(assets), { SUITE_MANIFEST_SIGNING_KEY: pem() }, quiet);
    expect(result.signed).toBe(true);
    expect(fs.existsSync(path.join(assets, MANIFEST_SIGNATURE_FILE_NAME))).toBe(true);
  });

  it('fails loudly on an unusable key rather than publishing an unverifiable manifest', () => {
    expect(() => signRelease(args(releaseDir()), { SUITE_MANIFEST_SIGNING_KEY: 'not a key' }, quiet)).toThrow();
  });
});

describe('generate-manifest-key', () => {
  it('prints instructions and writes nothing without a path', () => {
    expect(instructions()).toMatch(/generate-manifest-key\.mjs <path-for-private-key\.pem>/);
  });

  it('writes a 0600 key outside the repository and prints the trust-keys entry and secret command', () => {
    const target = path.join(dir, 'keys', 'suite.pem');
    const result = generateManifestKey(target);
    const key = fs.readFileSync(target, 'utf8');
    expect(key).toMatch(/BEGIN PRIVATE KEY/);
    if (process.platform !== 'win32') expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    expect(result.keyId).toBe(keyIdFor(key));
    expect(result.trustKeyEntry).toBe(`  { id: '${result.keyId}', publicKey: '${publicKeyBase64(key)}' },`);
    expect(result.secretCommand).toBe(`gh secret set SUITE_MANIFEST_SIGNING_KEY < ${target}`);
    expect(result.trustKeyEntry).not.toContain('PRIVATE');
  });

  it('never overwrites an existing key', () => {
    const target = path.join(dir, 'existing.pem');
    fs.writeFileSync(target, 'precious');
    expect(() => generateManifestKey(target)).toThrow(/already exists/);
    expect(fs.readFileSync(target, 'utf8')).toBe('precious');
  });

  it('refuses a path inside the repository that git does not ignore, and allows an ignored one', () => {
    const inside = path.resolve(__dirname, '../../tool/release/should-not-exist.txt');
    expect(() => generateManifestKey(inside, { ignored: () => false })).toThrow(/inside the repository/);
    expect(fs.existsSync(inside)).toBe(false);
    const ignoredPath = path.resolve(__dirname, '../../tool/release/test-key-ignored.pem');
    try {
      expect(generateManifestKey(ignoredPath, { ignored: () => true }).target).toBe(ignoredPath);
    } finally {
      fs.rmSync(ignoredPath, { force: true });
    }
  });

  it('keeps key material out of version control', () => {
    const gitignore = fs.readFileSync(path.resolve(__dirname, '../../.gitignore'), 'utf8');
    expect(gitignore).toMatch(/^\*\.pem$/m);
  });
});
