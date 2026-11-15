# LumaStream (`apps/stream`)

Windows-first (macOS ported) live production app. Architecture: [docs/architecture/stream.md](../../docs/architecture/stream.md).

## Run

```sh
npm run dev:stream          # from the repo root; unset ELECTRON_RUN_AS_NODE if your shell sets it
```

Prerequisites: Node from `.nvmrc`; `prepare:*` scripts fetch the media engine (FFmpeg) and build the native audio helper. NDI and Zoom are optional and need their SDKs.

## Data directory and isolated runs

LumaStream keeps its workspace in `<appData>/LumaStream` and its Chromium profile in `<dataDirectory>/user-data`. Override the location with, highest priority first:

1. `LUMASTREAM_DATA_DIR=<dir>`
2. Electron's `--user-data-dir=<dir>` switch (`electron-vite dev -- --user-data-dir=<dir>`)

Recordings follow the recording preferences (default: the OS Videos folder), not the data directory; seed `recording-preferences.json` in the data directory to keep an isolated run's recordings and launch-time recovery scan out of your real folder. See ADR-0139.

## Interface notes

- The interface is dark only (ADR-0139); the OS colour scheme is ignored.
- Keyboard: Arrow moves the selected source and Alt+Arrow resizes it (Shift = 10 px) when focus is on a canvas or any non-text control; resize handles and the bottom-panel separator take Arrow keys; Docks > Move Dock reorders docks. Changes are announced through a polite live region.

## Verify

```sh
npx vitest run tests/apps/stream            # unit and component tests
npm run typecheck --workspace apps/stream
npm run e2e:ci --workspace apps/stream      # headless: recording, workspace settings, playback continuity and browser-source interaction
npm run test:ui --workspace apps/stream     # manual: camera and NDI smokes (hardware)
```

`tests/apps/stream/e2e/` also holds hardware- and network-gated smokes (capture probes, NDI, RTMP, provider docks) that are run by hand.
