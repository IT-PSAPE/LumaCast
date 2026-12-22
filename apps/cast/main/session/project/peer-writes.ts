import type { IpcMainInvokeEvent } from 'electron';
import {
  decodeBundleImportInput, decodeMediaAssetCreateInput, decodeSnapshotPatchShape, expectRpcPrimitiveArgs, validateBundleManifest,
  type BundleImportInput, type BundleManifest, type MediaAssetCreateInput,
} from '@lumacast/protocol';
import { createAutomationHandlers } from '../../ipc/automation';
import { createContentHandlers } from '../../ipc/content';
import { rpcContext, stringArg } from '../../ipc/rpc';
import { isMediaLibraryReference } from '../../media-source-path';
import { validateMediaSourceKind } from '../../media-validation';
import type { PersistenceServiceLike } from '../../persistence/persistence-protocol';
import { isPeerWriteOperation, type PeerWriteOperation } from './operations';

type Decode = (args: unknown[]) => unknown[];
type MediaWrite = 'createMediaAsset' | 'updateMediaAssetSrc' | 'deleteMediaAsset' | 'applyPatch' | 'finalizeImportBundle';
type HandlerMap = Record<Exclude<PeerWriteOperation, MediaWrite>, (event: IpcMainInvokeEvent, ...args: never[]) => unknown>;

/**
 * The renderer's own handlers, over a repository that hands back the arguments it is given:
 * a peer's write is decoded by exactly the code that decodes this machine's.
 */
const echo = new Proxy({}, { get: () => (...args: unknown[]) => args }) as unknown as PersistenceServiceLike;
const HANDLERS: HandlerMap = { ...createContentHandlers({ repo: echo }), ...createAutomationHandlers({ repo: echo }) };

const MEDIA_WRITES: Record<MediaWrite, Decode> = {
  createMediaAsset: ([input]) => [decodeMediaAssetCreateInput(input, rpcContext('createMediaAsset'))],
  // The third argument is only for this machine's own background copying.
  updateMediaAssetSrc: ([id, src]) => {
    expectRpcPrimitiveArgs([id, src], [stringArg('id'), stringArg('src')], rpcContext('updateMediaAssetSrc'));
    return [id, src];
  },
  deleteMediaAsset: ([id]) => {
    expectRpcPrimitiveArgs([id], [stringArg('id')], rpcContext('deleteMediaAsset'));
    return [id];
  },
  applyPatch: ([patch]) => [decodeSnapshotPatchShape(patch, rpcContext('applySnapshotPatch'))],
  finalizeImportBundle: ([manifest, input]) => [
    // Its media files were unpacked on the machine that opened it.
    { ...validateBundleManifest(manifest, rpcContext('finalizeImportBundle', 'manifest')), mediaFiles: [] },
    decodeBundleImportInput(input, rpcContext('finalizeImportBundle', 'input')),
  ],
};

/** Refuses what another machine may not do, and checks the rest as if it came from this machine's renderer. */
export function decodePeerWrite(operation: string, args: unknown[]): { operation: PeerWriteOperation; args: unknown[] } {
  if (!isPeerWriteOperation(operation)) throw new Error('This cannot be done from another computer.');
  if (Object.hasOwn(MEDIA_WRITES, operation)) return { operation, args: MEDIA_WRITES[operation as MediaWrite](args) };
  const handler = HANDLERS[operation as Exclude<PeerWriteOperation, MediaWrite>] as (event: unknown, ...args: unknown[]) => unknown[];
  return { operation, args: handler(null, ...args) };
}

async function assertSharedFile(source: string, type: MediaAssetCreateInput['type']): Promise<void> {
  if (!isMediaLibraryReference(source)) throw new Error('Files have to be copied to the host before they can be used.');
  await validateMediaSourceKind(source, type);
}

/** The host checks the bytes it received, not what it was told about them. */
export async function assertPeerFiles(operation: PeerWriteOperation, args: unknown[], base: PersistenceServiceLike): Promise<void> {
  if (operation === 'createMediaAsset') {
    const { src, type } = args[0] as MediaAssetCreateInput;
    await assertSharedFile(src, type);
  } else if (operation === 'updateMediaAssetSrc') {
    const asset = await base.getMediaAsset(args[0] as string);
    if (!asset) throw new Error(`Media asset not found: ${String(args[0])}`);
    await assertSharedFile(args[1] as string, asset.type);
  } else if (operation === 'finalizeImportBundle') {
    const [manifest, { connections }] = args as [BundleManifest, BundleImportInput];
    const replacements = connections.filter((choice) => choice.replacementPath);
    if (replacements.length === 0) return;
    const inspection = await base.inspectImportBundle(manifest);
    for (const { key, replacementPath } of replacements) {
      const missing = inspection.connections.find((connection) => connection.key === key);
      if (missing?.kind !== 'media' || !missing.mediaType) throw new Error(`Nothing to replace for ${key}`);
      await assertSharedFile(replacementPath!, missing.mediaType);
    }
  }
}
