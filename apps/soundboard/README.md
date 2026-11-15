# LumaSoundboard

Desktop soundboard: named boards of audio tiles with trim range, loop and per-sound keyboard shortcuts. Shortcuts work only while the LumaSoundboard window is focused; the app registers no system-wide (global) shortcuts.

## Commands

Run from `apps/soundboard` (Node from `.nvmrc`):

- `npm run dev` / `npm run build` / `npm run typecheck`
- `npm run e2e:ci` (builds, then drives the real app headless: create board, import a generated WAV, play it, remove, undo with the keyboard, relaunch and restore from Recently removed; needs a display, `xvfb-run` on Linux)
- `npm run dist:win|dist:mac|dist:linux`
- Tests (from the repo root): `npx vitest run tests/apps/soundboard`

## Data

Stored in `<appData>/LumaSoundboard/` (override with `LUMASOUNDBOARD_DATA_DIR` or the standard `--user-data-dir=<path>` switch to run an isolated library):

| Path | Purpose |
| --- | --- |
| `library.json` | The library, schema version 2 |
| `library.json.bak` | Rolling backup: the previous good library, written when a save changes the library |
| `library.json.damaged-<timestamp>` | A damaged file set aside during recovery (never deleted) |
| `audio/<soundId>.<ext>` | Managed copies of imported audio (mp3, wav, ogg, flac, m4a, aac, opus) |
| `trash/<removedAtMs>-<uuid>/` | Removed audio plus `removal.json` (what was removed and where it was), kept 30 days |

### library.json (v2)

```json
{ "version": 2, "boards": [{ "id": "<uuid>", "name": "Cues", "sounds": [{
  "id": "<uuid>", "name": "Door", "fileName": "<uuid>.wav",
  "playback": { "startTime": 0, "endTime": null, "loop": false, "shortcut": null }
}] }] }
```

Version 1 (no `playback`) is migrated on load. Names are 1-100 characters; `fileName` must equal `<sound id>.<extension>`; shortcuts are unique per board. Unknown fields invalidate the file.

### Backup and recovery

- If `library.json` cannot be read or fails validation, the app restores `library.json.bak`, sets the damaged file aside and shows a notice.
- With no usable backup the app offers **Try again** or **Start fresh (keeps a copy of the damaged file)**.

### Removal, undo and trash

- Removing a sound or board moves its audio to `trash/` with a `removal.json` record and shows an Undo toast; Cmd/Ctrl+Z undoes the latest removal. Entries stay restorable for 30 days, including after a restart, from the sidebar's **Recently removed** list.
- On each launch, trash entries older than 30 days are purged, and audio not referenced by the library is moved to the trash.

## Importing

**Add sounds** opens the file chooser; audio files (mp3, wav, ogg, flac, m4a, aac, opus) can also be dropped anywhere on the window while a board is open (a dashed overlay shows the drop target). Dropped paths are resolved in the preload and validated again in main.

## Portable boards

Use a board's context menu to choose **Export board…**, then choose a parent folder. LumaSoundboard creates a uniquely named folder containing `board.json` and copies of the board's audio. Move that whole folder to another computer, then choose **Import board…** in LumaSoundboard. Import creates a new board and new sound IDs while preserving names, trim ranges, loop settings, and shortcuts. The manifest is limited to 1 MiB. Only files referenced by `board.json` are imported; extra files such as `.DS_Store` are ignored.

The portable folder uses the versioned `lumasoundboard-board` format. It is separate from the app's recovery backup and from Cast's `.cst` deck bundles.

## Security

Sandboxed renderer, trusted-frame IPC, deny-all permissions, and a production CSP without `ws:`; the dev server adds the HMR websocket only in `serve` mode (`script/dev-csp.ts`).
