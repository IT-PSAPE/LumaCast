# ADR-0141: Removals survive restarts, and the Flux journal records patches

## Status

Accepted. Amends ADR-0126, ADR-0127 and ADR-0134.

## Date

2026-11-12

## Context

Round-2 review found that removing a photo (Flux) or a sound or board
(Soundboard) was undoable only until quit, although the confirm text promised
Undo and Soundboard already kept removed audio for 30 days: after a restart the
data was on disk but nothing in the app could bring it back. Flux also
journaled whole photo records (up to 100 history recipes each) on every edit,
and refetched the whole catalog after every command.

## Decision

- **Both apps persist removals and list them.** Soundboard writes
  `removal.json` (the sound or board record, its former position and board
  name) into the trash entry beside the audio; Flux writes
  `catalog.json.trash.json` (removed photos with recipes and history, their
  catalog positions, batches). Both keep 30 days, purge on launch, and ignore
  an unreadable or invalid record, so a damaged trash only costs
  recoverability. Both UIs list the entries under "Recently removed" and
  restore them; Cmd/Ctrl+Z undoes the latest removal. Soundboard's old
  20-removal session stack is replaced by the persisted list. Flux bounds its
  trash file (50 batches, 64 MB, oldest first).
- **Flux library undo.** In the Library view Cmd/Ctrl+Z walks back removals,
  ratings and favourites (a renderer-side stack of 50); with it empty, and
  always in the editor, it undoes the active photo's last edit.
- **Journal patches.** A journal line records a whole photo only for one the
  catalog did not have; for an existing photo it records the fields that
  changed plus `drop/keep/add` slices of `history` and `future`. Whole-photo
  lines written by earlier versions still replay. The idle checkpoint skips a
  journal under 25 lines and 256 KB; quit and a replayed journal at launch
  still fold it.
- **Catalog deltas.** `get_app_delta { since }` returns the photos that
  changed after a catalog version (a bounded log of 500 changes), the removed
  ids, the catalog order only when membership changed, and the small
  selection, activity and jobs lists; it falls back to the full state when the
  version is unknown or no longer covered. The renderer applies it, keeping
  the identity of unchanged photos. `get_app_state` is unchanged for agents.
- **Render timeout.** A render job running longer than 120 s fails alone, its
  worker is terminated and replaced, and the queue continues.
- **Dropped audio (Soundboard).** Files dropped on the window are resolved to
  paths in the preload (`webUtils.getPathForFile`) and imported by main with
  the same validation as the chooser (audio extensions, regular files, no
  symlinks). A compromised renderer could therefore ask main to copy a file with
  an audio extension from anywhere readable; the file only becomes playable
  inside the app.

## Consequences

- Removal copy can truthfully promise Undo and a 30-day window.
- A Flux edit costs a journal line of a few KB instead of up to tens of KB for
  a photo with a full history, and a command refresh moves only what changed.
