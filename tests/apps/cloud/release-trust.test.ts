import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { assertManifestMatchesRelease, ReleaseSignatureError, verifySignedManifest } from '../../../apps/cloud/main/suite/manifest-verify';
import { fetchAllowlisted, UntrustedUrlError } from '../../../apps/cloud/main/suite/github-allowlist';
import type { AppRelease } from '@lumacast/suite';

describe('Cloud release trust', () => {
  it('strips authorization on redirect and rejects untrusted destinations', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/file' } }))
      .mockResolvedValueOnce(new Response('ok'));
    const url = 'https://api.github.com/repos/IT-PSAPE/LumaCast/releases';
    await fetchAllowlisted(fetch, url, { headers: { Authorization: 'Bearer test-token' } });
    expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer test-token' });
    expect(fetch.mock.calls[1]?.[1]?.headers).not.toHaveProperty('Authorization');

    fetch.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://untrusted.invalid/file' } }));
    await expect(fetchAllowlisted(fetch, url)).rejects.toThrow(UntrustedUrlError);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('verifies signed bytes and rejects tampering or a different release', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const keys = [{ id: 'test', publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }];
    const bytes = Buffer.from(JSON.stringify({
      schema: 1, app: 'cast', version: '1.2.3', tag: 'cast-v1.2.3', keyId: 'test',
      generatedAt: '2026-01-01', assets: [], metadata: {},
    }));
    const signature = Buffer.from(sign(null, bytes, privateKey).toString('base64'));
    const manifest = verifySignedManifest(bytes, signature, keys);
    const release: AppRelease = {
      app: 'cast', version: '1.2.3', tag: 'cast-v1.2.3', legacy: false,
      publishedAt: null, notesUrl: '', notes: null, assets: [],
    };
    expect(() => assertManifestMatchesRelease(manifest, release)).not.toThrow();
    expect(() => assertManifestMatchesRelease(manifest, { ...release, version: '1.2.4' })).toThrow(ReleaseSignatureError);
    const tampered = Buffer.from(bytes.toString().replace('1.2.3', '1.2.4'));
    expect(() => verifySignedManifest(tampered, signature, keys)).toThrow(ReleaseSignatureError);
  });
});
