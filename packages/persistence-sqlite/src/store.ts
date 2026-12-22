import path from 'node:path';
import { runMigrations } from './migrations';
import { setMediaLibraryDirectory } from './media-source-utils';
import { SqliteDatabase } from './sqlite';
import { automationApi } from './repositories/automation';
import { backupApi } from './repositories/backup';
import { bundlesApi } from './repositories/bundles';
import { elementsApi } from './repositories/elements';
import { itemsApi } from './repositories/items';
import { mediaApi } from './repositories/media';
import { overlaysStagesApi } from './repositories/overlays-stages';
import { playlistsApi } from './repositories/playlists';
import { projectionsApi } from './repositories/projections';
import { slideTagsApi } from './repositories/slide-tags';
import { slidesApi } from './repositories/slides';
import { snapshotApi } from './repositories/snapshot';
import { themesApi } from './repositories/themes';
import { timersApi } from './repositories/timers';
import { automationInternals } from './repositories/automation';
import { backupInternals } from './repositories/backup';
import { bundlesInternals } from './repositories/bundles';
import { itemsInternals } from './repositories/items';
import { mediaInternals } from './repositories/media';
import { orderingInternals } from './repositories/ordering';
import { overlaysStagesInternals } from './repositories/overlays-stages';
import { playlistsInternals } from './repositories/playlists';
import { projectionsInternals } from './repositories/projections';
import { seedInternals } from './repositories/seed';
import { slideTagsInternals } from './repositories/slide-tags';
import { slidesInternals } from './repositories/slides';
import { slideReadsInternals } from './repositories/slide-reads';
import { snapshotInternals } from './repositories/snapshot';
import { themesInternals } from './repositories/themes';
import { timersInternals } from './repositories/timers';
import type { RepositoryApi, RepositoryContext } from './repositories/context';
import {
  applyConnectionTuning,
  migrateLegacyRecastDatabase,
  reportRepositoryProgress,
  type RepositoryOptions,
} from './repositories/support';

export type {
  ProjectRecoveryHooks,
  RepositoryInitializationProgress,
  RepositoryOptions,
  RepositoryProgress,
  RestoreProjectBackupOptions,
  RestoreProjectBackupProgress,
} from './repositories/support';

/**
 * Connection owner. The aggregate behaviour lives in `./repositories/*`; each
 * module contributes a public `*Api` group and a `*Internals` group that are
 * installed on the prototype below, so the runtime surface is the same as the
 * single class this used to be.
 */
class CastRepositoryCore {
  private db: SqliteDatabase;
  /** Advanced by the snapshot module when it stamps patches. */
  protected patchVersion = 0;
  private readonly dbPath: string;
  private closed = false;

  constructor(options: RepositoryOptions) {
    this.dbPath = options.dbPath;
    // Lets `media-source-utils` resolve `cast-media://library/<hash>` refs
    // (and detect broken ones) against this process's actual library
    // directory — see media-source-utils.ts for the reference format.
    setMediaLibraryDirectory(path.join(options.userDataPath, 'media'));
    // A session copy lives in its own folder and must never claim the legacy library.
    if (path.dirname(path.resolve(this.dbPath)) === path.resolve(options.userDataPath)) {
      migrateLegacyRecastDatabase(options.userDataPath, this.dbPath);
    }
    this.db = new SqliteDatabase(this.dbPath);
    applyConnectionTuning(this.db);
    runMigrations(this.db, this.dbPath, {
      onProgress: (progress) => reportRepositoryProgress(options.onProgress, {
        operation: 'initialize',
        ...progress,
      }),
    });
    if (options.seed !== false) {
      // The seed method is a repository-internal group installed on the
      // prototype after this class is declared, so it is not on this type.
      (this as unknown as RepositoryContext).seedIfEmpty();
    }
  }

  /** Releases the SQLite connection. Safe to call more than once. */
  close(): void {
    if (this.closed) return;
    this.db.close();
    this.closed = true;
  }
}

Object.assign(
  CastRepositoryCore.prototype,
  automationApi,
  backupApi,
  bundlesApi,
  elementsApi,
  itemsApi,
  mediaApi,
  overlaysStagesApi,
  playlistsApi,
  projectionsApi,
  slideTagsApi,
  slidesApi,
  snapshotApi,
  themesApi,
  timersApi,
  automationInternals,
  backupInternals,
  bundlesInternals,
  itemsInternals,
  mediaInternals,
  orderingInternals,
  overlaysStagesInternals,
  playlistsInternals,
  projectionsInternals,
  seedInternals,
  slideTagsInternals,
  slidesInternals,
  slideReadsInternals,
  snapshotInternals,
  themesInternals,
  timersInternals,
);

export type CastRepository = CastRepositoryCore & RepositoryApi;

/**
 * The only cast in the facade: TypeScript cannot see the methods installed by
 * `Object.assign` above, so the constructor is re-typed to the composed
 * instance type (core + every module's public API).
 */
export const CastRepository = CastRepositoryCore as unknown as new (options: RepositoryOptions) => CastRepository;
