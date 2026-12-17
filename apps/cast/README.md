# LumaCast (apps/cast)

The presentation, lyric and playback app: playlists of presentations and lyric
items, a slide canvas editor, themes/overlays/stages/automations/timers, NDI output
(audience and stage), and an AI assistant with an MCP host. Electron + React 19.

Architecture lives in [`docs/architecture/cast.md`](../../docs/architecture/cast.md)
and the ADRs in [`docs/adr`](../../docs/adr). Shortcuts are in
[`docs/keyboard-shortcuts.md`](../../docs/keyboard-shortcuts.md).

## Layout

| Path | Process | Contents |
| --- | --- | --- |
| `main/` | Electron main | window, IPC (`main/ipc`), media capability + `cast-media:` scheme, NDI service/host, persistence host, MCP host, agent runtime |
| `main/preload.ts` | preload | typed `castApi` bridge (sandboxed, context-isolated) |
| `renderer/` | renderer | React app: `screens/`, `features/`, `contexts/`, `components/`, `runtime/` |
| `renderer/runtime/cast-gateway.ts` | renderer | the only module that reads `window.castApi` (ESLint-enforced); error reporting and optimistic updates |
| `script/` | tooling | `dev.mjs` launcher, `dev-csp.ts` (dev-only CSP relaxation) |
| `tests/apps/cast` (repo root) | tests | unit/integration mirroring source paths; `e2e/` Playwright specs |

Domain, protocol, persistence, playback and UI code lives in `packages/*`
(`@lumacast/*`); the layering is enforced by `npm run check:architecture`.

## Develop

Use Node from `.nvmrc` (`nvm use`), then from the repo root:

```sh
npm ci
npm run dev            # electron-vite dev, hot reload
npm run build:cast     # production build into apps/cast/out
npm run typecheck --workspace apps/cast
npm run lint
npx vitest run tests/apps/cast
npm run check:architecture
npm run test:e2e       # Playwright against the built app
npm run dist:mac --workspace apps/cast  # or dist:win / dist:linux
```

`npm run dev` unsets `ELECTRON_RUN_AS_NODE` for you. Run from a plain shell if you
launch Electron yourself.

### Stream runtime

LumaCast hosts LumaStream's runtime (`@lumacast/stream-host`) in its own main process. Nothing of it exists until the
renderer first calls `castApi.startStreamRuntime()`; then it keeps its data in `<userData>/stream` and runs until quit.
Opening Show or Edit never starts it, so no camera, microphone or screen permission is requested. Its NDI host and
presentation worker are bundled as `stream-ndi-host.js` and `stream-presentation-worker.js` next to Cast's own
`ndi-host.js`. Release packaging prepares and verifies the platform's FFmpeg,
audio helper and Zoom SDK from an approved bundle. Linux supports FFmpeg
streaming and recording, while application audio and Zoom are unavailable.
Set the public client IDs and bundle configuration described in
[`docs/release-setup.md`](../../docs/release-setup.md#cast-stream-resources).

### Profiles (isolated user data)

All state lives in Electron's `userData` directory (`lumacast.sqlite`, `media/`,
`thumbs/`, NDI config, agent config and credentials). Point the app at a scratch
profile to avoid touching your real data:

```sh
npm run dev --workspace apps/cast -- --user-data-dir=/tmp/cast-profile
```

Add `--remote-debugging-port=9333` to drive the window over CDP.

### macOS Keychain

The assistant's provider API key is encrypted with Electron `safeStorage`, which
is backed by the macOS Keychain. The first time a saved key is *decrypted* the
OS may show a Keychain prompt, and `decryptString` can block the main process
until it is answered. Only the key hint is stored in plaintext, so the settings
screen never triggers the prompt. With the default profile a dev run can
therefore appear to hang on first launch; use a scratch `--user-data-dir` (no
saved key, no prompt) when you do not need the assistant.

## NDI

NDI output needs the NDI runtime installed on the machine (NDI Tools). When it
cannot be loaded, switching Audience or Stage on shows "NDI runtime not found",
turns the output back off, and links to NDI Tools. The native addon is
`packages/ndi-native` (`npm run build:ndi-native`).

## Resilience and security notes

- Each workbench region (canvas, inspector, library, playback panel, chat) has its
  own error boundary with "Reload panel"; live output is rendered outside every
  panel. The root boundary reloads through main recovery, which restores the last
  live slide.
- The packaged CSP has no loopback `connect-src` and no inline `<style>`; the dev
  server relaxes both (`script/dev-csp.ts`, dev only). Electron permissions are
  denied except `local-fonts` (`main/permissions.ts`).
