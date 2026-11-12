/** Snapshot, backup, bundle import/export and project-level queries. */
import { readDeckBundleArchive, writeDeckBundleArchive } from '../deck-bundle-archive';
import { revokeAllManagedMedia } from '../media-capability';
import { type IpcContext } from './context';
import { buildMediaDerivativePatchReconcilePlan, executeMediaDerivativePatchReconcilePlan, reconcileMediaDerivativeSnapshotChange } from './media-reconcile';
import { defineHandlers, rpcContext } from './rpc';
import { type Id } from '@lumacast/kernel';
import { type AppSnapshot, type BundleBrokenReferenceDecision, type BundleExportOptions, CodecError, type ExportTextFileInput, type ProjectBackup, type SearchContentInput, decodeAppSnapshotShape, decodeBundleBrokenReferenceDecision, decodeBundleExportOptions, decodeExportTextFileInput, decodeSearchContentInput, decodeSnapshotPatchShape, expectRpcPrimitiveArgs, validateProjectBackupAsync } from '@lumacast/protocol';
import { writeFile } from 'node:fs/promises';

export function createProjectHandlers(ctx: IpcContext) {
  const { repo, mediaLibrary, mediaDerivatives, reportPersistenceProgress, getSnapshotWithHeartbeat, sanitizeSuggestedFileBaseName, sanitizeSuggestedBundleName, ensureFileExtension, ensureBundleExtension, showSaveDialogForEvent, showOpenDialogForEvent, pathGrants } = ctx;
  return defineHandlers({
    getSnapshot: () => getSnapshotWithHeartbeat(),
    applySnapshotPatch: async (_event, patch: import('@lumacast/protocol').SnapshotPatch) => {
      const decoded = decodeSnapshotPatchShape(patch, rpcContext('applySnapshotPatch'));
      const reconcilePlan = await buildMediaDerivativePatchReconcilePlan(repo, decoded);
      await repo.applyPatch(decoded);
      executeMediaDerivativePatchReconcilePlan(reconcilePlan, mediaDerivatives);
    },
    restoreFromSnapshot: async (_event, snapshot: AppSnapshot) => {
      const decoded = decodeAppSnapshotShape(snapshot, rpcContext('restoreFromSnapshot'));
      const previous = await repo.getSnapshot();
      const restored = await repo.restoreFromSnapshot(decoded);
      reconcileMediaDerivativeSnapshotChange(previous, restored, mediaDerivatives);
      return restored;
    },
    chooseBundleExportPath: async (event, suggestedName: string) => {
      expectRpcPrimitiveArgs([suggestedName], [{ name: 'suggestedName', kind: 'string' }], rpcContext('chooseBundleExportPath'));
      const result = await showSaveDialogForEvent(event, {
        title: 'Export Deck Bundle',
        defaultPath: `${sanitizeSuggestedBundleName(suggestedName)}.cst`,
        filters: [{ name: 'CST Bundle', extensions: ['cst'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (result.canceled || !result.filePath) return null;
      const exportPath = ensureBundleExtension(result.filePath);
      pathGrants.grant('bundle-export', exportPath);
      return exportPath;
    },
    chooseBundleImportPath: async (event) => {
      const result = await showOpenDialogForEvent(event, {
        title: 'Import Deck Bundle',
        filters: [{ name: 'CST Bundle', extensions: ['cst'] }],
        properties: ['openFile'],
      });
      const importPath = result.canceled ? null : (result.filePaths[0] ?? null);
      if (importPath) pathGrants.grant('bundle-import', importPath);
      return importPath;
    },
    chooseImportReplacementMediaPath: async (event) => {
      const result = await showOpenDialogForEvent(event, {
        title: 'Choose Replacement Media',
        filters: [{ name: 'Media', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'm4v'] }],
        properties: ['openFile'],
      });
      const replacementPath = result.canceled ? null : (result.filePaths[0] ?? null);
      if (replacementPath) pathGrants.grant('replacement-media', replacementPath);
      return replacementPath;
    },
    exportBundle: async (_event, itemIds: Id[], filePath: string, options?: BundleExportOptions) => {
      const ctx = rpcContext('exportBundle');
      expectRpcPrimitiveArgs(
        [itemIds, filePath],
        [
          { name: 'itemIds', kind: 'stringArray' },
          { name: 'filePath', kind: 'string' },
        ],
        ctx,
      );
      const validatedOptions = options === undefined
        ? undefined
        : decodeBundleExportOptions(options, rpcContext('exportBundle', 'options'));
      const normalizedPath = ensureBundleExtension(filePath);
      pathGrants.assertGranted('bundle-export', normalizedPath);
      const bundle = await repo.exportBundle(itemIds, validatedOptions);
      await writeDeckBundleArchive(normalizedPath, bundle);
      return { filePath: normalizedPath, itemCount: bundle.items.length };
    },
    exportTextFile: async (event, input: ExportTextFileInput) => {
      const decoded = decodeExportTextFileInput(input, rpcContext('exportTextFile'));
      const result = await showSaveDialogForEvent(event, {
        title: 'Export',
        defaultPath: `${sanitizeSuggestedFileBaseName(decoded.suggestedName, 'export')}.${decoded.extension}`,
        filters: [{ name: decoded.filterName, extensions: [decoded.extension] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (result.canceled || !result.filePath) return null;
      const normalizedPath = ensureFileExtension(result.filePath, decoded.extension);
      await writeFile(normalizedPath, decoded.text, 'utf8');
      return { path: normalizedPath };
    },
    inspectImportBundle: async (_event, filePath: string) => {
      expectRpcPrimitiveArgs([filePath], [{ name: 'filePath', kind: 'string' }], rpcContext('inspectImportBundle'));
      pathGrants.assertGranted('bundle-import', filePath);
      const bundle = await readDeckBundleArchive(filePath);
      return repo.inspectImportBundle(bundle);
    },
    finalizeImportBundle: async (_event, filePath: string, decisions: BundleBrokenReferenceDecision[]) => {
      const ctx = rpcContext('finalizeImportBundle');
      expectRpcPrimitiveArgs([filePath], [{ name: 'filePath', kind: 'string' }], ctx);
      if (!Array.isArray(decisions)) {
        throw new CodecError(ctx, `decisions must be an array, got ${typeof decisions}`);
      }
      const validatedDecisions = decisions.map((decision, index) =>
        decodeBundleBrokenReferenceDecision(decision, rpcContext('finalizeImportBundle', `decisions[${index}]`))
      );
      pathGrants.assertGranted('bundle-import', filePath);
      for (const decision of validatedDecisions) {
        if (decision.action === 'replace' && decision.replacementPath) {
          pathGrants.assertGranted('replacement-media', decision.replacementPath);
        }
      }
      // A relink points at a file outside the app just as an import does, so
      // the replacement is copied into the library before it is persisted.
      const adoptedDecisions = await Promise.all(validatedDecisions.map(async (decision) => (
        decision.action === 'replace' && decision.replacementPath
          ? { ...decision, replacementPath: await mediaLibrary.adopt(decision.replacementPath) }
          : decision
      )));
      const bundle = await readDeckBundleArchive(filePath);
      const snapshot = await repo.finalizeImportBundle(bundle, adoptedDecisions);
      mediaDerivatives.scheduleBatch(snapshot.mediaAssets.map((asset) => asset.id));
      return snapshot;
    },
    // Reuses the existing full project-backup validator (`packages/protocol/src/deck-bundles.ts`,
    // issue #145/#146) instead of re-implementing per-table validation here —
    // that would mirror internal domain shapes wholesale, which issue #150's
    // fixed decisions rule out. `packages/persistence-sqlite/src/store.ts`'s own
    // `restoreProjectBackup` also validates before mutating (it never touches
    // the live database before that check passes), but that validation lives
    // in the repository, not main; running it here too satisfies "validation
    // occurs in main before repository invocation" directly. The thrown
    // `ProjectBackupValidationError` is re-wrapped as a `CodecError` so its
    // message carries the same `[boundary/operation]` shape as every other
    // RPC failure.
    restoreProjectBackup: async (_event, backup: ProjectBackup) => {
      try {
        reportPersistenceProgress({
          operation: 'restoreProjectBackup',
          phase: 'validation',
          completed: 0,
          total: 0,
        });
        await validateProjectBackupAsync(backup, {
          onProgress: ({ validatedRows, totalRows }) => {
            reportPersistenceProgress({
              operation: 'restoreProjectBackup',
              phase: 'validation',
              completed: validatedRows,
              total: totalRows,
            });
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new CodecError(rpcContext('restoreProjectBackup'), message);
      }
      const result = await repo.restoreProjectBackup(backup);
      // Recovery swaps the entire database out from under the renderer, so
      // every managed-media capability minted from the pre-recovery project
      // stops resolving here (issue #159). The result this returns is masked
      // on the way out, which re-mints grants for the restored project — the
      // renderer's new snapshot is complete, and any id it still holds from
      // the replaced project now fails as `revoked-id`.
      revokeAllManagedMedia();
      return result;
    },
    getProjectOverview: () => repo.getProjectOverview(),
    searchContent: (_event, input: SearchContentInput) =>
      repo.searchContent(decodeSearchContentInput(input, rpcContext('searchContent'))),
  });
}
