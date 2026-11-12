import { describe, expect, it } from 'vitest';
import { manifestAsset, parseReleaseManifest } from '@lumacast/suite';

const SHA = `${'A'.repeat(86)}==`;
const valid = () => ({
  schema: 1,
  app: 'cast',
  version: '1.2.0',
  tag: 'cast-v1.2.0',
  keyId: 'key-1',
  generatedAt: '2026-11-12T00:00:00.000Z',
  assets: [{ name: 'LumaCast-1.2.0-arm64-mac.zip', size: 10, sha512: SHA }],
  metadata: { 'latest-mac.yml': SHA },
});
const parse = (value: unknown) => parseReleaseManifest(JSON.stringify(value));

describe('parseReleaseManifest', () => {
  it('parses a well-formed manifest and finds assets by name', () => {
    const manifest = parse(valid());
    expect(manifest.app).toBe('cast');
    expect(manifestAsset(manifest, 'LumaCast-1.2.0-arm64-mac.zip')?.size).toBe(10);
    expect(manifestAsset(manifest, 'missing')).toBeUndefined();
  });

  it.each([
    ['not JSON', () => 'nope'],
    ['an array', () => JSON.stringify([])],
    ['an unknown schema', () => JSON.stringify({ ...valid(), schema: 2 })],
    ['an unknown app', () => JSON.stringify({ ...valid(), app: 'nope' })],
    ['a malformed key id', () => JSON.stringify({ ...valid(), keyId: 'a b' })],
    ['a short digest', () => JSON.stringify({ ...valid(), assets: [{ name: 'a', size: 1, sha512: 'abc' }] })],
    ['a negative size', () => JSON.stringify({ ...valid(), assets: [{ name: 'a', size: -1, sha512: SHA }] })],
    ['a duplicate asset', () => JSON.stringify({ ...valid(), assets: [{ name: 'a', size: 1, sha512: SHA }, { name: 'a', size: 1, sha512: SHA }] })],
    ['a bad metadata digest', () => JSON.stringify({ ...valid(), metadata: { 'latest.yml': 'x' } })],
    ['missing metadata', () => JSON.stringify({ ...valid(), metadata: undefined })],
  ])('rejects %s', (_label, text) => {
    expect(() => parseReleaseManifest(text())).toThrow(/Invalid release manifest/);
  });
});
