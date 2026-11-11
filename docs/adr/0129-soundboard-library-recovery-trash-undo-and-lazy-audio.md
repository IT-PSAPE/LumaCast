# ADR-0129: Soundboard library recovery, trash with undo, and lazy audio elements

## Status

Accepted

## Context

The soundboard library is one `library.json` plus managed audio files. A
damaged manifest left the app unusable, removal deleted audio immediately, and
every tile created an `Audio` element on mount, so a large board opened one
media connection per sound.

## Decision

- Backup and recovery: a rolling `library.json.bak` is written before each
  save (skipped when the current file is itself invalid). If the manifest fails
  to parse or validate, the store restores a valid backup, sets the damaged file
  aside as `library.json.damaged-<timestamp>`, and the UI shows a notice. With
  no usable backup the store throws `LibraryDamagedError`; the UI shows a
  damaged screen whose "Start fresh" sets both files aside (never deletes) and
  starts an empty library. Start fresh is allowed only while the library is
  damaged.
- Trash and undo: removing a sound or board moves its audio to
  `trash/<timestamp>-...` instead of deleting it. Undo is a session-only LIFO
  stack (limit 20) driven by a toast; a new removal replaces the toast. A
  restored sound's shortcut is cleared if another sound claimed it meanwhile.
  On launch, trash older than 30 days is purged and audio not referenced by the
  library is moved to the trash (orphan GC), so nothing is lost silently.
- Lazy audio: `useSoundPlayer` creates its `Audio` element only when the sound
  is first played or when its tile is entered or focused (`prepare()`; the range
  editor needs the duration). A play requested before the element exists
  starts once metadata arrives. The element, its listeners and timers are
  disposed when the tile unmounts (including on removal) or the sound id
  changes.

## Consequences

A corrupt manifest costs at most one save of changes. Removal is reversible for
the session and recoverable from `trash/` for 30 days. Large boards open with
no media elements; the range editor and duration appear on first hover or
focus, and the first play of an unvisited tile is delayed by metadata loading.
Autoplay relies on Electron's default `no-user-gesture-required` policy.
