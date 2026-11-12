# ADR-0139: Stream is dark-only, and its data directory is overridable

## Status

Accepted.

## Date

2026-11-12

## Context

Round-2 review found that emulating a light colour scheme had no effect on
Stream and asked whether that is a defect or a decision. Separately, Stream
ignored `--user-data-dir` (it always used `<appData>/LumaStream`), so tests and
reviewers could not isolate a run without backing up the real profile; Flux and
Chord already honour `LUMAFLUX_DATA_DIR` and `LUMACHORD_DATA_DIR`.

## Decision

- **Dark only is a product decision.** Stream is an operator tool run beside
  capture software, a mixer and a camera in dim rooms, where a light chrome
  washes out the program monitor and tally colours (red = on air, amber =
  connecting). `index.html` pins `data-theme="dark"`, the stylesheet pins
  `color-scheme: dark`, and nothing reads `prefers-color-scheme`, so the app
  looks identical whatever the OS requests. The shared tokens still define a
  light theme, so supporting it later is a one-line change plus a contrast pass
  over the tally and meter colours; it is deferred, not impossible.
- **Data directory resolution** (`main/data-directory.ts`), highest first:
  `LUMASTREAM_DATA_DIR`, then Electron's `--user-data-dir=<path>`, then
  `<appData>/LumaStream`. The Chromium profile always lives in
  `<dataDirectory>/user-data`. Recordings are unaffected: they go where the
  recording preferences say (default: the OS Videos folder), so an isolated run
  should also seed `recording-preferences.json`.

## Consequences

- Reviewers can run `electron-vite dev -- --user-data-dir=/tmp/x` safely, and
  CI smokes launch the built app with `LUMASTREAM_DATA_DIR` (covering the
  override end to end).
- A light-scheme request is intentionally ignored; a unit test pins the
  dark-only markers so it cannot regress silently.
