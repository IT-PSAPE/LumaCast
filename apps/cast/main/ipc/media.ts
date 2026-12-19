/** Media assets, the managed library and derivatives. */
import { resolveManagedMedia } from '../media-capability';
import { validateMediaSourceKind } from '../media-validation';
import { MAX_EMBEDDED_IMAGE_OUTPUT_BYTES, MAX_TRUSTED_EMBEDDED_IMAGE_BYTES, fitWithinBounds, validateEncodedImageForNativeDecode } from '../media-derivatives';
import { type IpcContext } from './context';
import { defineHandlers, rpcContext } from './rpc';
import { type Id } from '@lumacast/kernel';
import { CodecError, type MediaAssetCreateInput, type MediaAssetListInput, decodeMediaAssetCreateInput, decodeMediaAssetListInput, expectRpcPrimitiveArgs } from '@lumacast/protocol';
import { nativeImage } from 'electron';

export function createMediaHandlers(ctx: IpcContext) {
  const { repo, mediaLibrary, mediaDerivatives } = ctx;
  return defineHandlers({
    createMediaAsset: async (_event, asset: MediaAssetCreateInput) => {
      const input = decodeMediaAssetCreateInput(asset, rpcContext('createMediaAsset'));
      // The file the user picked is copied into the library first, so what gets
      // persisted is a reference to our copy and the project stops depending on
      // a path only they can keep alive.
      const patch = await mediaLibrary.withRepository(repo, async (original) => {
        await validateMediaSourceKind(input.src, input.type);
        return original.createMediaAsset({ ...input, src: await mediaLibrary.adopt(input.src) });
      });
      const assetId = patch.upserts.mediaAssets?.[0]?.id;
      if (assetId) mediaDerivatives.schedule(assetId);
      return patch;
    },
    deleteMediaAsset: async (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deleteMediaAsset'));
      const patch = await repo.deleteMediaAsset(id);
      mediaDerivatives.invalidate(id);
      return patch;
    },
    updateMediaAssetSrc: async (_event, id: Id, src: string) => {
      expectRpcPrimitiveArgs(
        [id, src],
        [{ name: 'id', kind: 'string' }, { name: 'src', kind: 'string' }],
        rpcContext('updateMediaAssetSrc'),
      );
      const patch = await mediaLibrary.withRepository(repo, async (original) => {
        const asset = await original.getMediaAsset(id);
        if (!asset) throw new Error(`Media asset not found: ${id}`);
        await validateMediaSourceKind(src, asset.type);
        return original.updateMediaAssetSrc(id, await mediaLibrary.adopt(src));
      });
      mediaDerivatives.invalidate(id);
      mediaDerivatives.schedule(id);
      return patch;
    },
    reclaimMediaLibrary: () => mediaLibrary.reclaim(repo),
    ensureMediaDerivative: (_event, assetId: Id) => {
      expectRpcPrimitiveArgs([assetId], [{ name: 'assetId', kind: 'string' }], rpcContext('ensureMediaDerivative'));
      return mediaDerivatives.ensure(assetId);
    },
    uploadMediaDerivativeFallback: (_event, assetId: Id, generationToken: string, sourceFingerprint: string, bytes: Uint8Array) => {
      expectRpcPrimitiveArgs(
        [assetId, generationToken, sourceFingerprint],
        [
          { name: 'assetId', kind: 'string' },
          { name: 'generationToken', kind: 'string' },
          { name: 'sourceFingerprint', kind: 'string' },
        ],
        rpcContext('uploadMediaDerivativeFallback'),
      );
      if (!(bytes instanceof Uint8Array)) {
        throw new CodecError(rpcContext('uploadMediaDerivativeFallback', 'bytes'), `must be a Uint8Array, got ${typeof bytes}`);
      }
      return mediaDerivatives.uploadFallback(assetId, generationToken, sourceFingerprint, bytes);
    },
    // `src` is a managed media id (issue #159), resolved here with an explicit
    // declared use: cover art is only ever read off a grant issued for audio.
    // An unknown, revoked, malformed or wrong-use reference returns null — the
    // same "no cover art" result an unreadable file already produced, with no
    // path and no reason disclosed to the renderer.
    getAudioCoverArt: async (_event, src: string) => {
      expectRpcPrimitiveArgs([src], [{ name: 'src', kind: 'string' }], rpcContext('getAudioCoverArt'));
      const resolved = resolveManagedMedia(src, 'audio');
      if (!resolved.ok) return null;
      const filePath = resolved.filePath;
      try {
        const { parseFile } = await import('music-metadata');
        const metadata = await parseFile(filePath);
        const picture = metadata.common.picture?.[0];
        if (!picture) return null;
        const encoded = validateEncodedImageForNativeDecode(picture.data, MAX_TRUSTED_EMBEDDED_IMAGE_BYTES);
        const image = nativeImage.createFromBuffer(Buffer.from(picture.data));
        if (image.isEmpty()) return null;
        const targetSize = fitWithinBounds(encoded.width, encoded.height, 64, 64);
        const output = image.resize({ ...targetSize, quality: 'good' }).toPNG();
        if (output.byteLength > MAX_EMBEDDED_IMAGE_OUTPUT_BYTES) return null;
        return `data:image/png;base64,${output.toString('base64')}`;
      } catch {
        return null;
      }
    },
    listMediaAssets: (_event, input: MediaAssetListInput) =>
      repo.listMediaAssets(decodeMediaAssetListInput(input, rpcContext('listMediaAssets'))),
  });
}
