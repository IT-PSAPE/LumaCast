# @lumacast/persistence-sqlite

SQLite persistence for the project database: the `SqliteDatabase` wrapper (reentrant transactions via savepoints), the single ordered migration runner (verified backup, foreign-key check after table rebuilds), the repository/store, snapshots/patches for undo, and project backup/recovery.

- Entry: `src/index.ts`
- Depends on: `@lumacast/protocol`, `composition`, `automation`, `kernel`
- Used by: `apps/cast` (database utility process)
