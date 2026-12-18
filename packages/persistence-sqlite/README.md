# @lumacast/persistence-sqlite

Cast's main-process SQLite repository, migrations and project recovery.

## Storage contracts

Mutations return a `SnapshotPatch`. Decode stored values through
`@lumacast/protocol`. Transactions are synchronous, and SQL values use
placeholders. Restores run in a transaction after validation.

## Migrations

Append a migration in `src/migrations/definitions.ts` with the next version.
Keep shipped migrations unchanged and make structural changes idempotent.
Update backup column specifications and validators in `@lumacast/protocol`
when the schema changes. Cover data migration, foreign keys and fresh database
equivalence in the migration tests.
