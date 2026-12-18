# LumaSoundboard

Named boards of audio tiles with trim ranges, loops and focused-window shortcuts.

## Develop

Run from the repository root.

```sh
npm run dev:soundboard
npm run typecheck --workspace apps/soundboard
npm run ci -- --app soundboard --only unit
npm run ci -- --app soundboard --e2e
```

The launch check needs a display. On Linux, run it with `xvfb-run -a`.

## Library

Set `LUMASOUNDBOARD_DATA_DIR` for an isolated library. Imports copy audio into
the app's managed storage. The app keeps a rolling library backup and preserves
damaged files during recovery.

Removed sounds and boards can be restored from **Recently removed** for 30 days.
Cmd/Ctrl+Z also undoes the latest removal. Shortcuts work only while the board's
window is focused.

## Transfer boards

Choose **Export board…** from a board's context menu. Move the resulting folder
and choose **Import board…** on the other machine. The copy receives new IDs and
retains audio, names, trim ranges, loops and shortcuts.
