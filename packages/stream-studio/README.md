# @lumacast/stream-studio

The LumaStream renderer: workbench, canvas composition, audio mixer, docks, dialogs, popout windows and the `features/*` hooks. Folder names inside `src/` match the former `apps/stream/renderer`.

## Public API

| Entry | Purpose |
| --- | --- |
| `src/index.ts` | The studio components, hooks and helpers an app shell or another app composes (see the file for the full list). |
| `@lumacast/stream-studio/styles.css` | Every class the studio components use. An app imports it before its own shell CSS. |

The host app keeps its own shell: `App.tsx`, `main.tsx`, `chrome/title-bar.tsx`, `index.html` and the `:root`, `*`, `body`, `.app-shell*`, `.loading` and `.fatal*` rules. The app's Tailwind source list must include `packages/stream-studio/src`.

## Invariants

- The studio talks to the main process only through `window.streamApi` (`src/env.d.ts` declares it from `@lumacast/stream-model`).
- `features/streaming/zoom-media-port.ts` installs a `window` `message` listener when it is imported. Keep it reachable from the entry (it is, through `use-streaming` and `zoom-output`) and do not set `sideEffects: false` in this package.
- Feature folders under `src/features/<name>` keep the architecture checker's public-index, isolation and cycle rules.
- Vite-only imports (`?url` worklets, `?inline` wasm from `@sapphi-red/web-noise-suppressor`, `.svg`, per-component `.css`) mean the consuming app must bundle this package with Vite; the app keeps the `inlineWasmDataUris` plugin and `assetsInlineLimit: 0`.

## Depends on / used by

Depends on `@lumacast/stream-model`, `ui`, `selection` and `playback`. Used by `apps/stream`.

Tests: `tests/packages/stream-studio/`.
