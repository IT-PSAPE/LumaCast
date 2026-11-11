import { describe, expect, it, vi } from 'vitest';
import { neutralRecipe } from '@lumacast/photo-model';
import { createLumafluxProtocol, previewUrl, type ProtocolDeps } from '../../../../apps/flux/main/lumaflux-protocol';
import { PreviewStore } from '../../../../apps/flux/main/preview-store';

function setup(overrides: Partial<ProtocolDeps> = {}) {
  const photos = new Map([['p1', { id: 'p1', revision: 0, path: '/x/p1.jpg', recipe: neutralRecipe() }]]);
  const deps: ProtocolDeps = {
    photo: (id) => {
      const photo = photos.get(id);
      if (!photo) throw new Error('NOT_FOUND');
      return photo;
    },
    photoIds: () => [...photos.keys()],
    stat: async () => ({ size: 1, mtimeMs: 1, ctimeMs: 1 }),
    renderThumbnail: vi.fn(async () => Buffer.from('thumb')),
    onRenderFailure: vi.fn(),
    previews: new PreviewStore(),
    ...overrides,
  };
  return { deps, photos, protocol: createLumafluxProtocol(deps) };
}
const get = (url: string, method = 'GET') => ({ url, method });

describe('lumaflux protocol', () => {
  it('serves a thumbnail once per cache key even for concurrent requests', async () => {
    const { deps, protocol } = setup();
    const [a, b] = await Promise.all([
      protocol.handle(get('lumaflux://asset/p1?revision=0')),
      protocol.handle(get('lumaflux://asset/p1?revision=0')),
    ]);
    expect(a.status).toBe(200);
    expect(b.headers.get('Content-Type')).toBe('image/jpeg');
    expect(await a.text()).toBe('thumb');
    await protocol.handle(get('lumaflux://asset/p1'));
    expect(deps.renderThumbnail).toHaveBeenCalledTimes(1);
  });

  it('serves a rendered preview by token without any path or recipe in the URL', async () => {
    const { deps, protocol } = setup();
    const token = deps.previews.put(Buffer.from('frame'));
    const response = await protocol.handle(get(previewUrl(token)));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('frame');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('rejects malformed tokens, unknown tokens, unknown hosts and non-GET requests', async () => {
    const { deps, protocol } = setup();
    deps.previews.put(Buffer.from('frame'));
    for (const url of [
      'lumaflux://preview/not-a-token',
      'lumaflux://preview/..%2F..%2Fetc%2Fpasswd',
      'lumaflux://preview/00000000-0000-4000-8000-000000000000',
      'lumaflux://elsewhere/p1',
      'lumaflux://asset/unknown',
    ]) {
      expect((await protocol.handle(get(url))).status).toBe(404);
    }
    const token = deps.previews.put(Buffer.from('x'));
    expect((await protocol.handle(get(previewUrl(token), 'POST'))).status).toBe(404);
  });

  it('reports a failed render so the library can re-check the original', async () => {
    const { deps, protocol } = setup({
      renderThumbnail: vi.fn(async () => {
        throw new Error('ENOENT');
      }),
    });
    expect((await protocol.handle(get('lumaflux://asset/p1'))).status).toBe(404);
    expect(deps.onRenderFailure).toHaveBeenCalledWith('p1');
  });

  it('does not cache thumbnails for photos removed during a render and prunes removed ones', async () => {
    const { photos, protocol, deps } = setup();
    await protocol.handle(get('lumaflux://asset/p1'));
    photos.delete('p1');
    protocol.prune();
    expect((await protocol.handle(get('lumaflux://asset/p1'))).status).toBe(404);
    expect(deps.renderThumbnail).toHaveBeenCalledTimes(1);
  });
});
