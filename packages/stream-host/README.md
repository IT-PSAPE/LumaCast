# @lumacast/stream-host

The LumaStream main-process services: IPC handlers and validation, project and media stores, recording and streaming output (FFmpeg), desktop capture, NDI and Zoom hosts, YouTube Live, global hotkeys, shutdown coordination and the application menu. It also owns `native/` (audio helpers, Zoom addon), `vendor/` (staged FFmpeg), `third-party/` notices and `script/` (media-engine, audio-helper, Zoom and packaging scripts).

## Public API (`src/index.ts`)

| Export | Purpose |
| --- | --- |
| `registerStreamIpc`, stores, managers and controllers | What `apps/stream/main/index.ts` constructs and wires together. |
| `configureMediaEngine({ vendorDirectory })` | Tells the host where the unpackaged media engine lives (`<host>/vendor`). Call once before any output starts. |
| `new ZoomSdkStreaming(zoomLive, getContents, { developmentAddonDirectory })` | The unpackaged addon directory (`<host>/native/zoom/build/Release`). |
| `new DesktopCaptureController(getWindow, rendererFile)` | `rendererFile` is the packaged renderer `index.html` that counts as a trusted frame. |

The host never calls `app.getAppPath()` or uses `__dirname` to find its own files. The app computes the host directory and passes the paths in.

## Scripts

`npm run dev|pack|prepare:*` stay on the app (`apps/stream/package.json`) and call `packages/stream-host/script/*.mjs` from the app directory. `dev.mjs` and `pack.mjs` treat the current directory as the app (electron-builder.yml, build output); the prepare scripts work on the host's `native/` and `vendor/`. `electron-builder.yml` reads staged files from `../../packages/stream-host/...`.

## Invariants

- Only `ndi-host-runtime.ts` imports `@lumacast/ndi-native` (ADR-0119); it runs behind `ndi-host.ts` in a utility process. The architecture checker enforces this.
- The app keeps the runtime dependencies (`sharp`, `yazl`, `yauzl`, `@hyzyla/pdfium`, `@office-kit/*`) in its own `package.json` so electron-vite externalizes them and electron-builder packages them.
- `ndi-host.ts` and `presentation-worker.ts` are separate bundle entries in the app's electron-vite config.

## Depends on / used by

Depends on `@lumacast/stream-model`, `desktop` and `ndi-native`. Used by `apps/stream`.

Tests: `tests/packages/stream-host/`.
