# ADR-0144: Soundboard transfers boards as portable folders

## Status

Implemented.

## Context

LumaSoundboard stores board metadata in `library.json` and managed audio in a
separate app-data directory. Copying that full directory can relocate a
library, but there was no user-facing way to carry one board to another
machine. The rolling JSON backup is recovery-only and does not include audio.

## Decision

Add main-process-owned **Export board…** and **Import board…** workflows. Export
chooses a parent folder and creates a uniquely named child folder containing
`board.json` plus copied referenced audio under `audio/`. Import chooses that
folder and admits only the manifest's referenced audio into managed storage.
The renderer sends board IDs through IPC and never receives filesystem paths.

The app-owned `lumasoundboard-board` format has version 1 and contains one
board's name, sound names, managed audio filenames, and persisted playback
settings. It does not contain library IDs. Import assigns fresh board and sound
IDs, keeps the existing per-board shortcut uniqueness rules, and appends the
new board. Unknown manifest fields, unsupported versions, malformed filenames,
missing or symlinked referenced files, and files outside the package audio
folder are rejected. Unreferenced loose files and platform folder metadata are
ignored.

The generated audio ordinals expand as needed and the manifest is limited to
1 MiB. Audio sizes are checked for safe integer overflow and copied as streams,
without imposing a separate total audio-size cap.
Export creates a new destination exclusively, copies audio before publishing
the manifest, and removes only paths it created after a controlled failure.
Import copies audio with exclusive destination creation and removes partial
managed copies if validation or the library save fails. The format is a plain
folder rather than an archive, so it needs no compression dependency and can be
copied or inspected with ordinary file tools.

The format remains separate from Cast's `.cst` deck bundles and from
`library.json.bak`. Audio remains user-provided content; the transfer is local
and does not upload or redistribute files.

## Consequences

- One board and its playback settings can move between Soundboard profiles by
  moving one folder.
- Imported identities do not collide with existing library entries, and
  shortcuts may repeat on other boards as they do in the regular library.
- Physical-key shortcuts are preserved as stored; users may need to re-record
  them if the destination keyboard or operating system uses different keys.
- An abrupt process exit can leave an incomplete export folder without a
  published `board.json`; users can remove that incomplete folder manually.
