# ADR-0132: Chord crash recovery by per-document autosave snapshots

## Status

Accepted

## Context

A LumaChord project lives in memory until the user saves it. A crash, a power
cut or a force quit lost every unsaved cue timing, which is the slow, manual
part of making a lyric video. There was also no record of why a project's media
failed to load when it opened.

## Decision

- The renderer snapshots a dirty document to main at most every 2 seconds
  (throttle with a trailing write, not a debounce, so an uninterrupted edit
  still saves). Main writes `<userData>/recovery/<project id>.recovery.json`
  through a temp file and rename, serialised on one queue so a clear cannot be
  overtaken by an older write.
- One file per project id, never a single shared file, so several windows or
  documents cannot overwrite each other. Ids that are not filename-safe are
  hashed; the real id is kept inside the record.
- A snapshot exists only while it is needed: it is removed when the document is
  saved, replaced by another, or closed with Don't Save (before the close is
  requested, then re-armed if main vetoes the close).
- At launch the renderer lists snapshots and offers Restore or Discard per
  entry. Restore goes through document navigation (the open document is
  protected first), loads the snapshot as an unsaved document, and keeps the
  snapshot until the next save. Snapshots are validated with the project schema
  on read; an invalid file is deleted, not offered.
- Restoring does not widen write authority (ADR-0124): a recovered project path
  is approved for Save only when it is a `.lumachord` path; otherwise Save falls
  back to the Save As dialog. Recovered media is re-admitted through the same
  admission as an opened project.
- `openProject` and `readRecovery` return the media that could not be admitted
  with a reason (`not-found`, `unsupported`, `too-large`, `unreadable`); the
  open still succeeds and the missing-media UI states the reason.

## Alternatives considered

- Autosave to the project file or a sibling file: rewrites the user's file
  without consent and cannot cover an untitled project.
- One recovery file for the whole app: a second window's write would replace
  the first window's work.
- Operation-log recovery: more precise than snapshots but much more code, for
  documents that are small enough to snapshot whole.

## Consequences

- Worst-case loss is about two seconds of edits. Snapshots hold the document in
  its in-memory form (absolute media paths); they are not project files.
- Undo history is not recovered; a restored document starts with an empty
  history.
- A crash during the narrow window between discard-on-close and the close
  completing can lose a snapshot the user chose to discard, which is intended.
