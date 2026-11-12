# @lumacast/persistence-sqlite

The project database: SQLite (`node:sqlite`) storage for the Cast project, migrations, project backup and recovery. Main-process only.

## Public API (`src/index.ts`)

| Export | Purpose |
| --- | --- |
| `CastRepository` | The facade over the database. Composed from per-aggregate method groups in `src/repositories/` (`slides.ts`, `slide-reads.ts`, `themes.ts`, `playlists.ts`, ...); each group is declared with `defineMethods` and mixed in by `store.ts` (ADR-0135), so the public type is derived from the groups. |
| `MIGRATIONS`, `runMigrations`, `LATEST_SCHEMA_VERSION`, `FutureSchemaVersionError`, `MigrationBackupError` | The canonical migration list and runner. |
| `createTestRepository`, `withDeterministicRuntime` | Test and fixture support (also used by `benchmarks/`). |
| `resolveLocalMediaSourcePath` | Maps a managed-media source back to a stored path. |

Backup and recovery live in `project-backup-io.ts`, `project-backup-restore.ts` and `legacy-project-backup.ts`; validation of the backup envelope is in `@lumacast/protocol`.

## Invariants

- Every mutation returns a `SnapshotPatch`; reads that cross the boundary go through `@lumacast/protocol` decoders.
- `SqliteDatabase.transaction` is synchronous: nested calls use SAVEPOINTs, a failing rollback never masks the original error, and an `async` callback is a type error plus a runtime `TypeError` (it would otherwise COMMIT before the awaited work ran).
- SQL values are always `?` placeholders; only internal table and column names are interpolated.
- Restores run in one transaction behind integrity gates; legacy v1 backups are replayed through the real migrations on a throwaway database.

## Authoring a migration

1. Append to `MIGRATIONS` in `src/migrations/definitions.ts` with the next dense version number. Migrations are append-only: never edit a shipped one.
2. Make `up` idempotent (`hasTable` / `hasColumn` / `IF NOT EXISTS` before each structural change). Set `requiresForeignKeysOff` when recreating a table.
3. Add or update a row validator and column spec in `@lumacast/protocol` (`project-backup-specs.ts`) so backups of the new schema validate, and bump the supported backup schema version.
4. Add tests under `tests/packages/persistence-sqlite/src/migrations/`: data transform, foreign-key check, and schema equivalence (a fresh database must match a migrated one); add an index test if queries change (`perf-indexes.test.ts`).
5. Update `docs/architecture/cast.md` and add an ADR if the decision is durable.

## Depends on / used by

Depends on `@lumacast/automation`, `composition`, `kernel`, `protocol`. Used by `apps/cast` main.

Tests: `tests/packages/persistence-sqlite/`.
