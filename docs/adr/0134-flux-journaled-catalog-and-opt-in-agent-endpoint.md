# ADR-0134: Flux journaled catalog persistence, undoable removal, and opt-in agent endpoint

## Status

Accepted. Amended by ADR-0141 (removals persist across restarts; journal lines record patches).

## Context

Every Flux mutation (a slider commit, a rating) deep-cloned the whole catalog,
including up to 100 history recipes per photo, and rewrote the full
`catalog.json`. With 5,000 synthetic photos (40 MB of JSON) that cost about
340 ms and 40 MB of disk writes per edit, and `state()` cloned everything
again (about 190 ms). The agent (MCP) endpoint also started on every launch.

## Decision

- `PhotoService` keeps committed photos in an ordered `Map`; committed records
  are frozen and only ever replaced. A mutation works on a `Draft` that clones
  just the photos it touches, so a failed mutation leaves memory untouched and
  `state()` shares records instead of cloning them.
- Persistence is a snapshot plus an append-only journal:
  `catalog.json` (+ `.bak`) and `catalog.json.journal`. A mutation appends one
  fsynced line holding only the changed photos, removed ids and the activity
  row. The snapshot is rewritten atomically (temp + rename, previous snapshot
  copied to `.bak`) when the journal reaches 200 entries or 8 MB, 30 s after
  the last mutation, on `close()` (app quit) and when a journal was replayed at
  open. Every snapshot carries an `epoch`; only journal lines of that epoch are
  replayed, so a crash between writing a snapshot and discarding the journal
  never double-applies edits. A torn final line is ignored. A catalog without
  an epoch (older versions) is upgraded at open.
- `catalog.json` missing while `catalog.json.bak` exists is treated as a lost
  catalog: the backup is restored and the user is told (`restoredBecause:
  "missing"`). Edits made after the last snapshot of a lost catalog are not
  recoverable. A damaged `catalog.json` still restores the `.bak`, and sets the
  damaged file and its journal aside.
- Removing photos from the library keeps the removed records (with recipes and
  history) for undo. `restoreToLibrary` puts them back at their former
  positions; the renderer offers it as a 15 s Undo toast. (ADR-0141: they are
  now kept 30 days across restarts and listed under Recently removed.)
- The agent endpoint is opt-in. `settings.json` carries `enabled`; it is false
  by default and for settings saved before the toggle existed, so an upgrade
  does not silently keep an endpoint open. Turning it off closes the endpoint
  and deletes the connection file holding the token.
- Exports place files without overwriting: a hard link where the volume
  supports it, otherwise `copyFile` with `COPYFILE_EXCL` (exFAT and many
  network shares reject links). RAW decodes above the shared cache limit are
  held in one dedicated slot (at most 768 MB), never accumulated.
- The gallery grid and filmstrip mount only the rows/items near the viewport
  (`workspace/virtual-window.ts`, no dependency), and the grid is one tab stop
  with arrow-key navigation.

## Consequences

- Reading `catalog.json` alone is no longer enough to see the latest state
  until a checkpoint; tools that read it must also apply the journal or call
  `checkpoint()`.
- Mutations cost O(changed photos); opening a catalog still validates every
  photo.
- Users who relied on the always-on agent endpoint must enable it once in
  Agent access.
