import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppRelease, InstallArtifact, UpdateMetadata } from '@lumacast/suite';
import { ReleaseSignatureError, verifySignedManifest } from '../../../../apps/cloud/main/suite/manifest-verify';
import { createReleaseTrust, createSelfUpdateTrust, type FetchReleaseAsset } from '../../../../apps/cloud/main/suite/release-trust';
import type { TrustedManifestKey } from '../../../../apps/cloud/main/trust-keys';

const sha = (text: string) => createHash('sha512').update(text).digest('base64');

function makeKey(id: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const trusted: TrustedManifestKey = { id, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
  return { trusted, privateKey };
}

const ZIP = 'LumaCast-1.2.0-arm64-mac.zip';
const YAML_NAME = 'latest-mac.yml';
const YAML = 'version: 1.2.0\n';
const release: AppRelease = {
  app: 'cast',
  version: '1.2.0',
  tag: 'cast-v1.2.0',
  legacy: false,
  publishedAt: null,
  notesUrl: 'https://github.com/IT-PSAPE/LumaCast/releases/tag/cast-v1.2.0',
  assets: [],
};
const artifact: InstallArtifact = { kind: 'mac-zip', name: ZIP, url: 'https://x', sha512: sha('zip-bytes'), size: 9 };
const metadata: UpdateMetadata = { version: '1.2.0', files: [], path: ZIP, sha512: sha('zip-bytes'), releaseDate: null, sourceSha512: sha(YAML) };

function manifestFor(keyId: string, overrides: Record<string, unknown> = {}) {
  return {
    schema: 1,
    app: 'cast',
    version: '1.2.0',
    tag: 'cast-v1.2.0',
    keyId,
    generatedAt: '2026-11-12T00:00:00.000Z',
    assets: [
      { name: ZIP, size: 9, sha512: sha('zip-bytes') },
      { name: YAML_NAME, size: YAML.length, sha512: sha(YAML) },
    ],
    metadata: { [YAML_NAME]: sha(YAML) },
    ...overrides,
  };
}

function signed(key: ReturnType<typeof makeKey>, manifest: unknown) {
  const bytes = Buffer.from(JSON.stringify(manifest));
  return { bytes, signature: Buffer.from(sign(null, bytes, key.privateKey).toString('base64')) };
}

function fetcher(files: Record<string, Uint8Array | undefined>): FetchReleaseAsset {
  return async (_release, name) => files[name] ?? null;
}

const refused = (promise: Promise<unknown>) => expect(promise).rejects.toThrow(/Release signature missing or invalid/);

describe('verifySignedManifest', () => {
  it('accepts a manifest signed by a trusted key', () => {
    const key = makeKey('k1');
    const { bytes, signature } = signed(key, manifestFor('k1'));
    expect(verifySignedManifest(bytes, signature, [key.trusted]).tag).toBe('cast-v1.2.0');
  });

  it('refuses a manifest whose bytes changed after signing', () => {
    const key = makeKey('k1');
    const { bytes, signature } = signed(key, manifestFor('k1'));
    const tampered = Buffer.from(bytes.toString().replace('1.2.0', '1.2.1'));
    expect(() => verifySignedManifest(tampered, signature, [key.trusted])).toThrow(ReleaseSignatureError);
  });

  it('refuses a manifest signed by a key that is not trusted, and one naming an unknown key id', () => {
    const attacker = makeKey('k1');
    const trusted = makeKey('k1');
    const { bytes, signature } = signed(attacker, manifestFor('k1'));
    expect(() => verifySignedManifest(bytes, signature, [trusted.trusted])).toThrow(/does not verify/);
    const unknownId = signed(trusted, manifestFor('rotated-away'));
    expect(() => verifySignedManifest(unknownId.bytes, unknownId.signature, [trusted.trusted])).toThrow(/does not trust/);
  });

  it('supports rotation: either of two trusted keys may sign', () => {
    const oldKey = makeKey('old');
    const newKey = makeKey('new');
    const { bytes, signature } = signed(newKey, manifestFor('new'));
    expect(() => verifySignedManifest(bytes, signature, [oldKey.trusted, newKey.trusted])).not.toThrow();
  });

  it('refuses garbage, an empty signature and an oversized signature file', () => {
    const key = makeKey('k1');
    const { bytes } = signed(key, manifestFor('k1'));
    expect(() => verifySignedManifest(Buffer.from('{}'), Buffer.from('AAAA'), [key.trusted])).toThrow(ReleaseSignatureError);
    expect(() => verifySignedManifest(bytes, Buffer.from(''), [key.trusted])).toThrow(/does not verify/);
    expect(() => verifySignedManifest(bytes, Buffer.alloc(5000, 65), [key.trusted])).toThrow(/too large/);
  });
});

describe('createReleaseTrust', () => {
  it('is inactive with no trusted key: artifacts pass through and nothing is fetched', async () => {
    let fetched = 0;
    const trust = createReleaseTrust({ keys: [], fetchAsset: async () => { fetched += 1; return null; } });
    expect(trust.required).toBe(false);
    await expect(trust.authorizeArtifact({ release, artifact, metadata, platform: 'darwin' })).resolves.toBe(artifact);
    expect(fetched).toBe(0);
  });

  it('with a key: authorizes an artifact that matches the signed manifest and the metadata digest', async () => {
    const key = makeKey('k1');
    const { bytes, signature } = signed(key, manifestFor('k1'));
    const trust = createReleaseTrust({ keys: [key.trusted], fetchAsset: fetcher({ 'suite-manifest.json': bytes, 'suite-manifest.json.sig': signature }) });
    expect(trust.required).toBe(true);
    await expect(trust.authorizeArtifact({ release, artifact, metadata, platform: 'darwin' })).resolves.toMatchObject({ name: ZIP, sha512: artifact.sha512 });
  });

  it('fails closed when the release has no manifest or no signature', async () => {
    const key = makeKey('k1');
    const { bytes, signature } = signed(key, manifestFor('k1'));
    const none = createReleaseTrust({ keys: [key.trusted], fetchAsset: fetcher({}) });
    await refused(none.authorizeArtifact({ release, artifact, metadata, platform: 'darwin' }));
    const noSig = createReleaseTrust({ keys: [key.trusted], fetchAsset: fetcher({ 'suite-manifest.json': bytes }) });
    await refused(noSig.authorizeArtifact({ release, artifact, metadata, platform: 'darwin' }));
    const noManifest = createReleaseTrust({ keys: [key.trusted], fetchAsset: fetcher({ 'suite-manifest.json.sig': signature }) });
    await refused(noManifest.authorizeArtifact({ release, artifact, metadata, platform: 'darwin' }));
  });

  it('refuses a validly signed manifest of another release (replay of an old signed release)', async () => {
    const key = makeKey('k1');
    const { bytes, signature } = signed(key, manifestFor('k1', { version: '1.1.0', tag: 'cast-v1.1.0' }));
    const trust = createReleaseTrust({ keys: [key.trusted], fetchAsset: fetcher({ 'suite-manifest.json': bytes, 'suite-manifest.json.sig': signature }) });
    await refused(trust.authorizeArtifact({ release, artifact, metadata, platform: 'darwin' }));
  });

  it('refuses an artifact whose size or SHA-512 in latest*.yml disagrees with the signed manifest', async () => {
    const key = makeKey('k1');
    const { bytes, signature } = signed(key, manifestFor('k1'));
    const trust = createReleaseTrust({ keys: [key.trusted], fetchAsset: fetcher({ 'suite-manifest.json': bytes, 'suite-manifest.json.sig': signature }) });
    await refused(trust.authorizeArtifact({ release, artifact: { ...artifact, sha512: sha('evil') }, metadata, platform: 'darwin' }));
    await refused(trust.authorizeArtifact({ release, artifact: { ...artifact, size: 10 }, metadata, platform: 'darwin' }));
    await refused(trust.authorizeArtifact({ release, artifact: { ...artifact, name: 'Other.zip' }, metadata, platform: 'darwin' }));
  });

  it('refuses when latest-mac.yml itself is not the signed one', async () => {
    const key = makeKey('k1');
    const { bytes, signature } = signed(key, manifestFor('k1'));
    const trust = createReleaseTrust({ keys: [key.trusted], fetchAsset: fetcher({ 'suite-manifest.json': bytes, 'suite-manifest.json.sig': signature }) });
    await refused(trust.authorizeArtifact({ release, artifact, metadata: { ...metadata, sourceSha512: sha('swapped yml') }, platform: 'darwin' }));
    await refused(trust.authorizeArtifact({ release, artifact, metadata: { ...metadata, sourceSha512: undefined }, platform: 'darwin' }));
  });

  it('verifies a release once per session', async () => {
    const key = makeKey('k1');
    const { bytes, signature } = signed(key, manifestFor('k1'));
    let calls = 0;
    const trust = createReleaseTrust({
      keys: [key.trusted],
      fetchAsset: async (_r, name) => {
        calls += 1;
        return name === 'suite-manifest.json' ? bytes : signature;
      },
    });
    await trust.verifiedManifest(release);
    await trust.verifiedManifest(release);
    expect(calls).toBe(2);
  });
});

describe('createSelfUpdateTrust', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'self-update-trust-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const cloud: AppRelease = { ...release, app: 'cloud', tag: 'cloud-v0.2.0', version: '0.2.0' };
  const exe = 'LumaCloud-0.2.0-x64-win.exe';

  function trustFor(key: ReturnType<typeof makeKey>, overrides: Record<string, unknown> = {}) {
    const { bytes, signature } = signed(key, manifestFor('k1', { app: 'cloud', version: '0.2.0', tag: 'cloud-v0.2.0', assets: [{ name: exe, size: 3, sha512: sha('exe') }], metadata: {}, ...overrides }));
    const releaseTrust = createReleaseTrust({ keys: [key.trusted], fetchAsset: fetcher({ 'suite-manifest.json': bytes, 'suite-manifest.json.sig': signature }) });
    return createSelfUpdateTrust({ trust: releaseTrust, releaseFor: async (version) => (version === '0.2.0' ? cloud : undefined) });
  }

  it('is inactive without a trusted key', async () => {
    const trust = createSelfUpdateTrust({ trust: createReleaseTrust({ keys: [], fetchAsset: fetcher({}) }), releaseFor: async () => undefined });
    expect(trust.required).toBe(false);
    await expect(trust.verifyAvailable('0.2.0', [])).resolves.toBeUndefined();
    await expect(trust.verifyDownloaded('0.2.0', '/nope')).resolves.toBeUndefined();
  });

  it('accepts feed files (absolute URL or bare name) that the signed manifest lists with the same digest', async () => {
    const key = makeKey('k1');
    const trust = trustFor(key);
    await expect(trust.verifyAvailable('0.2.0', [{ url: `https://github.com/IT-PSAPE/LumaCast/releases/download/cloud-v0.2.0/${exe}`, sha512: sha('exe'), size: 3 }])).resolves.toBeUndefined();
    await expect(trust.verifyAvailable('0.2.0', [{ url: exe, sha512: sha('exe') }])).resolves.toBeUndefined();
  });

  it('refuses feed files that differ from, or are missing in, the signed manifest', async () => {
    const trust = trustFor(makeKey('k1'));
    await refused(trust.verifyAvailable('0.2.0', [{ url: exe, sha512: sha('evil') }]));
    await refused(trust.verifyAvailable('0.2.0', [{ url: 'Unlisted.exe', sha512: sha('exe') }]));
    await refused(trust.verifyAvailable('0.2.0', []));
    await refused(trust.verifyAvailable('9.9.9', [{ url: exe, sha512: sha('exe') }]));
  });

  it('checks the downloaded file against the manifest digest', async () => {
    const trust = trustFor(makeKey('k1'));
    const good = path.join(dir, exe);
    await writeFile(good, 'exe');
    await expect(trust.verifyDownloaded('0.2.0', good)).resolves.toBeUndefined();
    await writeFile(good, 'tampered');
    await refused(trust.verifyDownloaded('0.2.0', good));
  });
});
