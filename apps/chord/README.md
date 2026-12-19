# LumaChord

Create lyric videos from an audio track and timed cues.

## Develop

Run from the repository root.

```sh
npm run dev:chord
npm run typecheck --workspace apps/chord
npm run ci -- --app chord --only unit
npm run ci -- --app chord --e2e
```

The launch check needs a display. On Linux, run it with `xvfb-run -a`.

## Projects

Projects are validated `.lumachord` JSON files. Main admits media paths and owns
file writes. Media within the project folder is saved with relative paths.
**File > Collect Media…** makes a portable copy with its own project ID and
copies of referenced media. Move the entire folder and install its fonts on the
destination machine.

Unsaved projects are snapshotted for crash recovery. Use
`LUMACHORD_DATA_DIR` to run with an isolated profile.

## Timeline

Space plays or pauses, M adds a cue, T toggles Tap mode, and S splits the
selected cue at the playhead. Use arrow keys to move the playhead and
Cmd/Ctrl+Z to undo.
