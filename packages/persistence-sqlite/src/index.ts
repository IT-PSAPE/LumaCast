export type {
  ProjectRecoveryHooks,
  RepositoryInitializationProgress,
  RepositoryProgress,
  RestoreProjectBackupOptions,
  RestoreProjectBackupProgress,
  RepositoryOptions,
} from './store';
export { CastRepository } from './store';

export type { Migration, MigrationProgress, RunMigrationsOptions } from './migrations';
export {
  MIGRATIONS,
  FutureSchemaVersionError,
  LATEST_SCHEMA_VERSION,
  MigrationBackupError,
  runMigrations,
} from './migrations';

// Test-support helpers (a real repository handle and a deterministic id/clock
// runtime) for tests outside this package.
export type {
  TestRepositoryHandle,
  TestRepositoryPaths,
  CreateTestRepositoryOptions,
} from './test-support';
export { createTestRepository } from './test-support';

// Consumed by app/main/media-capability.ts to translate a managed-media
// capability id back to the stored `cast-media://...`/absolute path.
export { resolveLocalMediaSourcePath } from './media-source-utils';
