# LumaSoundboard

Desktop soundboard: named boards of audio tiles with trim range, loop and per-sound keyboard shortcuts. Shortcuts work only while the LumaSoundboard window is focused; the app registers no system-wide (global) shortcuts.

## Commands

Run from `apps/soundboard` (Node from `.nvmrc`):

- `npm run dev` / `npm run build` / `npm run typecheck`
- `npm run dist:win|dist:mac|dist:linux`
- Tests (from the repo root): `npx vitest run tests/apps/soundboard`

## Data

Stored in `<appData>/LumaSoundboard/`:

| Path | Purpose |
| --- | --- |
| `library.json` | The library, schema version 2 |
| `library.json.bak` | Rolling backup: the previous good library, written before every save |
| `library.json.damaged-<timestamp>` | A damaged file set aside during recovery (never deleted) |
| `audio/<soundId>.<ext>` | Managed copies of imported audio (mp3, wav, ogg, flac, m4a, aac, opus) |
| `trash/<removedAtMs>-<uuid>/` | Removed audio, kept 30 days |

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

- Removing a sound or board moves its audio to `trash/` and shows an Undo toast; undo is available for the session (most recent removal first).
- On each launch, trash entries older than 30 days are purged, and audio not referenced by the library is moved to the trash.

## Security

Sandboxed renderer, trusted-frame IPC, deny-all permissions, and a production CSP without `ws:`; the dev server adds the HMR websocket only in `serve` mode (`script/dev-csp.ts`).
