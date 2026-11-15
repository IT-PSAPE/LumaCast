# LumaChord

Lyric-video maker: an audio track and timed lyric cues become an MP4 (or audio, or a still frame). The renderer owns the document, playback and the export encoder (mediabunny in the renderer); main owns dialogs, the filesystem, the `lumachord://` media scheme, menus and the export file sink.

## Commands

Run from `apps/chord` (Node from `.nvmrc`):

- `npm run dev` / `npm run build` / `npm run typecheck`
- `npm run dist:mac|dist:win|dist:linux`
- `npm run e2e:ci`: headless export smoke test (below)
- Unit tests (from the repo root): `npx vitest run tests/apps/chord`

`LUMACHORD_DATA_DIR=<dir>` runs against a separate user-data directory (a demo profile, tests). A dev checkout uses `lumachord`, a packaged build `LumaChord`, so the two never share data.

## Project format (v2)

A `.lumachord` file is JSON validated by `shared/project-schema.ts`. The current version is **2** (`PROJECT_FORMAT_VERSION`).

| Field | Meaning |
| --- | --- |
| `formatVersion` | `2`. Newer files are rejected with an upgrade message; older ones are migrated by `shared/project-migrations.ts` before validation |
| `id`, `title`, `createdAt`, `updatedAt` | Identity. `id` also keys the crash-recovery snapshot |
| `composition` | `width`, `height`, `fps` (24, 25, 30 or 60) |
| `audio` | `null` or a media ref (`path`, `name`, `durationMs`) |
| `background` | `color`, or `image`/`video` with a media ref, `fit`, `dim`, `blur`, `loop` |
| `theme` | Preset id, text style, text box, transition |
| `cues` | Sorted by `startMs`: `id`, `startMs`, `endMs` (null = until the next cue), `text`, optional `richBody`, `override` (null = follows the theme) |

Media `path` is stored relative to the project file (forward slashes) when the media lives inside the project's folder, otherwise absolute. Main converts at the file boundary; everything else sees absolute paths. See ADR-0124.

## Portable project copies

Choose **File > Collect Media…** to create a new folder containing a snapshot
of the current project and copies of its referenced audio and background
media. Move the entire created folder to another computer, then open its
`.lumachord` file. The copy uses relative media paths and a separate project
ID. Install the project's font families on the destination system. If the app
or system stops during collection, an incomplete folder without a usable
project file may remain and can be removed manually. See ADR-0142.

## Autosave and crash recovery

While a document has unsaved changes the renderer snapshots it to main at most every 2 seconds (`renderer/shell/autosave.ts`). Main writes `<userData>/recovery/<project id>.recovery.json` atomically (temp file, then rename), one file per document, so several windows or documents never overwrite each other.

A snapshot is deleted when the document is saved, replaced by another document, or closed with **Don't Save**. Whatever is left at the next launch is offered in a banner: **Restore unsaved changes from \<time\>** or **Discard**. Restoring loads the snapshot as an unsaved document (title bar shows the edited dot), re-admits its media, and reports any file that is gone. A corrupt snapshot is deleted instead of offered. See ADR-0132.

Opening a project whose audio or background cannot be admitted still opens it. The missing-media UI says why: not found (with the path), unsupported type, too large, or unreadable.

## Keyboard

Playback and editing shortcuts are handled by the timeline (`renderer/features/timeline/use-timeline-shortcuts.ts`) while no text field has focus.

| Keys | Action |
| --- | --- |
| Space | Play / pause |
| Left, Right (Shift = 1 second) | Step the playhead one frame |
| Up, Down | Previous / next cue start |
| Home, End | Start / end |
| M | Add a cue at the playhead (marks the next cue in Tap mode) |
| T, L | Toggle Tap mode, toggle loop |
| S | Split the selected cue(s) at the playhead |
| [ , ] | Set the selected cue's start / end to the playhead |
| Cmd/Ctrl+Z, +Shift+Z | Undo, redo |
| Cmd/Ctrl+D | Duplicate the selected cue to the playhead |
| Delete, Backspace | Delete the selected cue(s) |
| Cmd/Ctrl+A | Select all cues |
| Cmd/Ctrl+=, -, 0 | Zoom in, out, fit |
| Alt+Left, Right | Move the selected cue(s) one frame |
| Alt+Shift+Left, Right | Trim the selected cue's end one frame |
| Ctrl+Alt+Left, Right | Trim the selected cue's start one frame |

The Alt keys edit cues without dragging. They stop on any snap point they would pass (another cue's start or end, the playhead, zero), so an imported time that is off the frame grid is never stepped over, and clamp like a drag does (no earlier than zero, no past a neighbour), saying why when they stop ("Can't extend past next cue"). Each press is one undo step, and the result ("Moved cue 3 to 0:12.083, snapped") is announced in a polite live region. On the lyric track, arrows alone move focus between cues, Space toggles selection, Enter shows the cue in the inspector without leaving the track, F2 edits its text and Escape in the text returns to the cue. Times are shown as `M:SS.mmm` everywhere. These shortcuts are ignored while a dialog, menu or popover is open, and while focus is outside the editing workspace.

The preview canvas carries a text alternative naming the cue on screen and its start time.

## Export smoke test

`npm run e2e:ci` starts the real export engine in a hidden Electron window (no display interaction), exports a one-second 320x180 24 fps H.264 MP4 with two cues, writes it to `output/playwright/chord-e2e/chord-e2e.mp4`, and validates it with a mediabunny probe: MP4 container, `avc` codec, dimensions, duration, exactly 24 frames, and visible lyric text in a decoded frame. It takes a few seconds and fails on a broken encode (a mediabunny or Electron upgrade, a regression in the frame renderer). On Linux CI run it under a virtual display (`xvfb-run`).

`tests/apps/chord/renderer/features/export/export.smoke.mjs` is the heavier, manual proof (frame-accurate background video, audio, resource release); see its fixtures there.

## Colour

Colours use the shared `ColorField` from `@lumacast/ui` (saturation area, hue and alpha sliders, hex entry, eyedropper). There is no native OS colour picker.
