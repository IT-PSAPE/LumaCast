# LumaSoundboard architecture

Per-app architecture for `apps/soundboard`. Shared layering rules are in [../ARCHITECTURE.md](../ARCHITECTURE.md).


`apps/soundboard` is a standalone Electron app for named soundboards and
independent audio playback (ADR-0126). Its main process owns the native audio
picker and a versioned `library.json` in its separate `LumaSoundboard` user-data
directory. Imports copy supported audio files into that directory's `audio/`
folder; moving the originals does not affect playback. Mutations are serialized
and manifests are replaced atomically. Removing a sound commits its board-entry
removal, then moves the managed audio copy into app trash. If the move fails, the
recovery manifest retains the managed filename so the app can retry or restore it.

The process-neutral `shared/desktop-api.ts` contract is exposed as
`window.soundboard` by a sandboxed preload. The renderer has no filesystem or
Electron access. Main validates IPC callers and input, and the
`lumasoundboard://audio/<sound-id>` protocol resolves only known managed audio,
with byte-range support. Navigation and new windows are blocked.

The React renderer owns independent audio players: pause preserves position,
the playhead seeks within selected bounds, stop returns to the selected start,
and switching boards stops the previous board. Each sound persists start/end
bounds, loop mode, and an optional physical-key shortcut in the version-2
manifest. Valid version-1 manifests migrate atomically on load. Main validates
settings and rejects duplicate shortcuts within a board; renderer validation
also checks bounds against decoded duration. End-of-range playback stops or
loops back to start. Playback position remains transient (ADR-0127).

Portable transfer is main-owned (ADR-0144). Export writes a new uniquely named
folder under the user-selected parent, copies each referenced managed audio
file, and publishes `board.json` last. Import reads the versioned
`lumasoundboard-board` manifest from a user-selected folder, validates only its
referenced audio files, then copies them into managed storage with fresh board
and sound IDs. Extra loose files are ignored. Both directions are bounded by
the 1 MiB manifest size; audio sizes are checked for safe integer overflow and
copied as streams. Renderer IPC accepts a board ID, never a file
path. This format carries one board and its playback settings; it is not the
library recovery backup or Cast's `.cst` bundle.

The app owns the current API session, canonical library snapshot, and one
exclusive mutation slot. Sound-setting intents merge with the current snapshot
when they acquire that slot. Each composed tile owns one audio resource keyed
by sound identity, a range-write owner, and shortcut recording. Pointer previews
and submitted range commands remain separate from saved playback bounds; rapid
In/Out marks compose pending commands without changing playback before a save.
API replacement, sound removal, and unmount retire pending work.

Keyboard shortcuts are handled by a focused renderer window, for the active
board only. Input editing, shortcut recording, composition, and repeated keydown
events suppress playback dispatch; no global keyboard hooks are registered.
The renderer reuses `@lumacast/ui` controls and its public shared theme, bundled
by the app's Tailwind/Vite pipeline. This app has
its own build and packaging commands; suite catalog, updater feeds, and hosted
release publishing remain limited to the existing managed products.

Removals persist (ADR-0141): the store writes a `removal.json` beside each trashed
entry, rebuilds the restorable list from those records at launch, and exposes
`listRemoved` / `restoreRemoved` next to `undoRemoval`. `save()` keeps the last
written library text in memory, so it never re-reads or re-parses the file and
writes the backup only when the library changed. IPC handlers parse every
renderer argument (ids, names, playback settings, dropped paths) before calling
the store. The data directory honours `LUMASOUNDBOARD_DATA_DIR` and
`--user-data-dir`; `npm run e2e:ci` drives the built app headless.

The removal manifest is written before the library drops the removed record.
On launch, a manifest whose item is still active is treated as an unfinished
intent. Valid removals keep matching files in `audio/` referenced until restore.
During a serialized restore the store checks that its destination is absent
before renaming the audio back. A restored
manifest remains on disk until its 30-day expiry because the rolling backup can
still refer to the removed generation; active records keep it out of Recently
removed. Duplicate manifests for the same removed IDs collapse to the newest
entry.

Sound and board removals are batched in groups of up to 200. Each removed item
keeps its own restore manifest and undo position, while a batch writes and returns
one library revision. Larger selections and their Undo action run as bounded batches.
