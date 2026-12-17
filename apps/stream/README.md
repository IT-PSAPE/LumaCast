# LumaStream (`apps/stream`)

Windows-first (macOS ported) live production app. Architecture: [docs/architecture/stream.md](../../docs/architecture/stream.md).

## Run

```sh
npm run dev:stream          # from the repo root; unset ELECTRON_RUN_AS_NODE if your shell sets it
```

Use the Node version in `.nvmrc`. Windows preparation downloads the pinned
FFmpeg build. On macOS, set `LUMASTREAM_MEDIA_ENGINE` to a static LGPL FFmpeg
with SRT, RIST, and VideoToolbox support for packaging. The audio helper needs
.NET on Windows or Xcode Command Line Tools on macOS. NDI and Zoom are optional
and need their SDKs.

`npm run dev:stream` keeps its development FFmpeg (including a GPL Homebrew build)
under `packages/stream-host/vendor/ffmpeg-development`. Packaging reads the release engine under
`packages/stream-host/vendor/ffmpeg`. Media-engine preparation is serialized per target. If a forced
stop leaves a preparation lock, confirm no preparation process is running and
remove the exact lock path reported by the command. Rerunning preparation recovers
the previous engine when promotion was interrupted.

To create an unpacked local package without the Zoom Meeting SDK, run
`npm run pack --workspace apps/stream -- --without-zoom`. This still prepares
the verified FFmpeg engine and the platform audio helper. The normal `pack`
and `dist:win`/`dist:mac` commands continue to include Zoom and require its SDK.

## Data directory and isolated runs

LumaStream keeps its workspace in `<appData>/LumaStream` and its Chromium profile in `<dataDirectory>/user-data`. Override the location with, highest priority first:

1. `LUMASTREAM_DATA_DIR=<dir>`
2. Electron's `--user-data-dir=<dir>` switch (`electron-vite dev -- --user-data-dir=<dir>`)

Recordings follow the recording preferences (default: the OS Videos folder), not the data directory; seed `recording-preferences.json` in the data directory to keep an isolated run's recordings and launch-time recovery scan out of your real folder. See ADR-0139.

## Interface notes

- The interface is dark only (ADR-0139); the OS colour scheme is ignored.
- Keyboard: Arrow moves the selected source and Alt+Arrow resizes it (Shift = 10 px) when focus is on a canvas or any non-text control; resize handles and the bottom-panel separator take Arrow keys; Docks > Move Dock reorders docks. Changes are announced through a polite live region.
- Drop supported media files or PDF and PowerPoint (`.pptx`) decks into the workbench to add them to the scene you are editing. Several images in one drop form a single image slideshow.
- Open **Add source** to create an input from the left sidebar or add an existing one from the gallery. Each added source has its own placement, visibility, effects, and mix settings. Matching captures and media reuse the same underlying input.
- In Studio Mode, transitioning sends Preview to Program and moves the outgoing scene into Preview. The stage source picker shows the available media and their scope. Use Preview to audition a clip silently and Program to play or replay the on-air source.
- New video and audio files play through the monitoring device when on Program. For an existing clip set to **Off**, choose **Monitor and Output** under **Audio Monitoring**. Select your speakers under **Settings → Audio → Monitoring device**.

## Verify

```sh
npx vitest run tests/apps/stream tests/packages/stream-model tests/packages/stream-studio tests/packages/stream-host   # unit and component tests
npm run typecheck --workspace apps/stream
npm run e2e:ci --workspace apps/stream      # recording, workspace, native drops and Studio sources, playback continuity, and media audio routing
npm run test:ui --workspace apps/stream     # manual: camera and NDI smokes (hardware)
```

`tests/apps/stream/e2e/` also holds hardware- and network-gated smokes (capture probes, NDI, RTMP, provider docks) that are run by hand.
