# Architecture Overview

This document is the short overview of the implemented ownership boundaries.
Per-app architecture, the package charters, and the domain workflows live in
[docs/architecture/](architecture/); decisions are indexed in
[docs/adr/README.md](adr/README.md).

## Where things live

| Document | Covers |
| --- | --- |
| [architecture/workspace.md](architecture/workspace.md) | The per-app source layout rules, workspace package charters, and the boundary rules the checker enforces. |
| [architecture/cast.md](architecture/cast.md) | LumaCast: NDI output and telemetry, Stream mode, renderer bootstrap, persistence and migrations, agent runtime, MCP host, media library and capabilities, themes, items, timers, backups and bundles. |
| [architecture/cloud.md](architecture/cloud.md) | LumaCloud, the suite manager. |
| [architecture/flux.md](architecture/flux.md) | LumaFlux photo editing and agent guidance. |
| [architecture/chord.md](architecture/chord.md) | LumaChord, the lyric-video maker. |
| [architecture/soundboard.md](architecture/soundboard.md) | LumaSoundboard. |
| [architecture/stream.md](architecture/stream.md) | LumaStream capture, mixing, output, and live production. |
| [architecture/recast.md](architecture/recast.md) | Recast local file processing and file authority. |
| [architecture/ci-and-releases.md](architecture/ci-and-releases.md) | The CI gate, release pipeline, and update feeds. |

## Dependency Boundaries

### Ownership and Process Layers

Each app owns its Electron main process, preload, and React renderer. Main owns
filesystem access, persistence, OS capture, and native modules. Preload exposes
an app-specific typed IPC contract; the renderer reaches privileged behavior
only through that contract. App `shared/` modules describe the wire types and
remain process-neutral.

Inside a renderer, the app root composes independent features. `application/`
modules connect multiple feature APIs to shell surfaces such as docks; screens
and `shell/` own page and layout composition. Features expose public `index.ts`
entries and do not import one another. Shared renderer helpers, contexts, and
hooks remain below that composition layer.

Workspace packages are shared below apps and cannot import app code. Renderer
imports use an explicit safe-package allow-list in
`tool/check_electron_architecture.mjs`; Electron, Node, native, and persistence
packages stay in main. Package dependencies are also default-deny and follow
the direction table in that checker. Node builtins are denied in every renderer
layer and every module of a renderer-approved package, including its internal
workspace dependencies. Type-only imports remain dependency edges governed by
the same ownership rules. The TypeScript AST scan covers `.ts`, `.tsx`, `.mts`,
`.cts`, `.js`, `.jsx`, `.mjs`, and `.cjs`, including template/JSX expressions and
CommonJS import-equals declarations and import-type queries. Imports naming emitted JavaScript resolve
to their TypeScript sources before boundary checks. The fixture suite fails
when a scenario has no source files.

`@lumacast/selection` supplies domain-independent selection behavior to every
app (ADR-0117). Pure string-ID transitions support controlled stores, while
React hooks manage transient collection selection. The same package resolves
context-menu targets, range anchors, group order, and sequential bulk actions.
Apps own persistence, confirmations, permissions, undo, playback, and locks.
Flux library removal, for example, removes catalog references atomically and
preserves original photo files; Cloud's selected-app actions remain explicit
management operations with per-app grants.

The repository is an npm workspace of seven self-contained apps under `apps/*`
— `cast` (LumaCast), `cloud` (LumaCloud), `flux` (LumaFlux), `chord`
(LumaChord), `soundboard` (LumaSoundboard), `stream` (LumaStream), and `recast` (Recast) — built on the
headless packages under `packages/*`. An app never imports another app and a
package never imports an app, in either direction; shared code lives in a
package. Dependency direction is enforced by
`tool/check_electron_architecture.mjs` (`npm run check:architecture`), which
parses static ES imports/exports (`.ts`, `.tsx`, `.mjs`, `.js`, and `.cjs` are
all code) and applies an exact allow-list, currently empty. Every app lives
under `apps/<app>/` (ADR-0043); the checker also verifies that each
`@lumacast/<x>` a package imports is declared in that package's `package.json`.

All seven apps pin Electron 44.10.2 and require macOS 13 or later. Smoke and
integration launchers resolve the Electron package installed for the selected
app and validate the executable's actual version before launching; they do not
assume a hoisted or app-local `node_modules` layout. Native feature requirements remain separate:
macOS application-audio capture, for example, requires macOS 14.2.
