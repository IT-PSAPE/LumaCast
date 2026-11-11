# ADR-0124: Chord project format v2, migrations, and main-owned write authority

## Status

Accepted

## Context

`.lumachord` files accepted exactly one format version and stored only absolute
media paths, so moving a project folder silently broke audio and background
with no way to upgrade files when the schema changes. Separately, `saveProject`
and `exportOpen` wrote to any renderer-supplied path.

## Decision

- Format version 2. A project file's media `path` is a forward-slash path
  relative to the project file when the media lives inside the project folder,
  otherwise absolute. Main converts at the file boundary (`readProjectFile`
  resolves to absolute, `writeProjectFile` relativizes); the renderer, IPC and
  the in-memory model only ever see absolute paths.
- `shared/project-migrations.ts` holds pure `vN -> vN+1` steps run before the
  strict current-version schema. Files from a newer format are rejected with an
  upgrade message. Add a step and bump `PROJECT_FORMAT_VERSION` for each
  schema change.
- Main only writes where a native dialog pointed or where a project was opened:
  `saveProject` requires the path to be a save-dialog result or a previously
  opened project path; `exportOpen` requires a path returned by
  `chooseExportPath`. Other paths are rejected.
- Missing media is a visible editor state with a Relink action, and export
  fails (or asks the user to confirm dropping audio or using a plain
  background) instead of degrading silently.

## Consequences

Moved projects keep working; v1 files open unchanged. Automation that exported
by naming an arbitrary path (the dev `__lumachordStartExport` hook) must call
`chooseExportPath` first. v1 builds cannot open v2 files.
