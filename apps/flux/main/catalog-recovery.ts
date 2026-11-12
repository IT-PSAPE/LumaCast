// Opens the catalog and resolves a damaged one: restore the last backup with a
// notice, or (when no usable backup exists) let the user start fresh. The
// damaged file is only ever set aside, never deleted.
import { CatalogDamagedError, PhotoService } from '@lumacast/photo-library';

export interface CatalogRecoveryDeps {
  open?: (catalogPath: string) => Promise<PhotoService>;
  startFresh?: (catalogPath: string) => Promise<PhotoService>;
  /** Asks whether to start with an empty catalog. Resolve false to abort launch. */
  confirmStartFresh: (detail: string, damagedPath: string) => Promise<boolean>;
  /**
   * Tells the user a backup was restored (not awaited). `path` is where the
   * damaged catalog was set aside, or the backup itself when the catalog was missing.
   */
  notifyRestored: (path: string, reason: 'damaged' | 'missing') => void;
}

export class CatalogRecoveryDeclined extends Error {
  constructor() {
    super('The photo catalog is damaged and was left untouched.');
  }
}

export async function openCatalogWithRecovery(catalogPath: string, deps: CatalogRecoveryDeps): Promise<PhotoService> {
  const open = deps.open ?? ((p) => PhotoService.open(p));
  const startFresh = deps.startFresh ?? ((p) => PhotoService.startFresh(p));
  try {
    const service = await open(catalogPath);
    if (service.restoredFrom) deps.notifyRestored(service.restoredFrom, service.restoredBecause ?? 'damaged');
    return service;
  } catch (error) {
    if (!(error instanceof CatalogDamagedError)) throw error;
    if (!(await deps.confirmStartFresh(error.message, catalogPath))) throw new CatalogRecoveryDeclined();
    return startFresh(catalogPath);
  }
}
