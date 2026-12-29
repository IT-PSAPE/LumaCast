import type { Photo } from '@lumacast/photo-model';
import { PassedOver } from './thumbnails';

export const LUMAFLUX_SCHEME = 'lumaflux';
/** Registered before `app.whenReady()`; it cannot be done later. */
export const LUMAFLUX_SCHEME_PRIVILEGES = { standard: true, secure: true, supportFetchAPI: true, stream: true } as const;

export interface ProtocolDeps {
  photo(id: string): Photo;
  thumbnail(photo: Photo): Promise<Uint8Array>;
  /** An earlier picture of the photo that is at hand, or null. */
  last(photo: Photo): Promise<Uint8Array | null>;
  /** The camera's own picture, or null when the file has none. */
  preview(photo: Photo): Promise<Uint8Array | null>;
  /** The library looks whether the original is still there. */
  onFailure(id: string): void;
}

/** `lumaflux://thumbnail/<photo id>?revision=N`, `lumaflux://last/<photo id>?revision=N` and `lumaflux://preview/<photo id>`. The id is looked up in the library; nothing in the address is used as a path. */
export function createLumafluxProtocol({ photo, thumbnail, last, preview, onFailure }: ProtocolDeps) {
  return async (request: Pick<Request, 'url' | 'method'>): Promise<Response> => {
    const url = new URL(request.url);
    const picture = { thumbnail, last, preview }[url.hostname];
    if (request.method !== 'GET' || !picture) return new Response(null, { status: 404 });
    const id = decodeURIComponent(url.pathname.slice(1));
    try {
      const bytes = await picture(photo(id));
      if (!bytes) return new Response(null, { status: 404 });
      return new Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': 'image/jpeg',
          // The address changes with every edit, so scrolling back need not ask again.
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (error) {
      if (error instanceof PassedOver) return new Response(null, { status: 503 });
      onFailure(id);
      return new Response(null, { status: 404 });
    }
  };
}
