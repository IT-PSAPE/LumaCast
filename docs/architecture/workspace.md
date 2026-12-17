# App tree and workspace packages

The per-app source layout rules and the workspace package charters and boundaries, enforced by `tool/check_electron_architecture.mjs`. Overview: [../ARCHITECTURE.md](../ARCHITECTURE.md).

### App tree (`apps/<app>`)

Written for Cast, the only app that ships the full workbench; the rules apply
per app.

- `<app>/main` is the Electron main-process bootstrap (window/menu/IPC wiring,
  security policy) plus the thin Electron-shaped shims in
  `apps/cast/main/ndi/` and `apps/cast/main/persistence/` that connect headless
  packages to utility processes.
  It is the process composition root and imports no renderer or feature code.
- `<app>/renderer` is the UI: screens, feature UI, shared components, and the
  contexts that wire package ports to concrete app state. It reaches main
  only through the typed `castApi` IPC contract (`@lumacast/protocol`); it
  imports no Electron, main-process, or database code.
- `<app>/renderer/components`, `utils`, `types`, and `rendering` are
  UI/rendering primitives and import no feature implementations. Presentation
  that more than one app needs belongs in `@lumacast/ui` instead.
- `<app>/renderer/shared` contains feature-independent helpers that features
  may consume; shared helpers do not import features. `<app>/renderer/hooks`
  contains app-wide hooks and also stays feature-independent. Feature
  coordination belongs in screens, shell, or application modules.
- `<app>/renderer/runtime` owns shared browser runtime services. Contexts and
  features may consume them, but runtime services do not import renderer UI,
  state, or feature implementations.
- Renderer UI is composed declaratively from named components. Shared and
  feature-owned primitives expose compound parts where a visual structure has
  meaningful slots (`Tabs.*`, `EmptyState.*`, `Section.*`, `Thumbnail.*`), and
  screens list those parts explicitly at the point of use. A visual state and
  its markup stay in the component that owns that state; unique UI is not
  hidden behind one-use React-node arrays, configuration registries, or remote
  aliases. Values are lifted only when they are reused or carry shared domain
  meaning. Control-flow guards remain appropriate for validation, events,
  async work, algorithms, exhaustive domain dispatch, and rendering hot paths
  (ADR 0036).
- Features (`apps/<app>/renderer/features/*`) do not import other features.
  Screens and the shell (`renderer/shell/`, `renderer/application/`,
  Stream's `renderer/docks/`, `renderer/dialogs/`, and `renderer/chrome/`,
  `App.tsx`, `main.tsx`, and `workbench-screen-router.tsx`) compose
  feature-owned pieces. Features import no screens or application shell.
  Every feature consumed outside its own directory exposes an `index.ts` public
  API, and screens, the shell, and application modules import through that API.
  Renderer contexts hold shared state contracts and providers and do not import
  feature implementations.
  UI primitives, contexts, hooks, and shared renderer helpers do not import
  screens or shell modules; dependencies flow toward those composition roots.
- Stream Scenes duplicates active captures through the Capture-owned
  `renderer/shared/scene-runtime-port.ts`, which returns a commit/rollback
  lease; App scopes that capability to visible draft source ids.
- Observability is consumed through a port; only screens, the shell/application, and the
  observability feature itself may reference
  `apps/<app>/renderer/features/observability` directly.
- Cast composes that port with `ObservabilityPortProvider`; context owners and
  user-facing NDI actions receive it through React context rather than a
  module-level registry.
- Cast's NDI engine-session boundary is `apps/cast/main/ndi` and
  `packages/engine`. The rest of Cast reaches NDI through `NdiServiceLike`,
  and `ndi-service-proxy.ts` is its sole writer of host commands. Stream has
  an independent adapter: only `packages/stream-host/src/ndi-host-runtime.ts` imports
  `@lumacast/ndi-native`; it runs behind `ndi-host.ts` in a utility process
  (ADR-0119). These two files are the only Stream native-host boundary.
  A `main/ndi/` directory in Cloud or Flux remains ordinary main code.
- An app-scoped alias (`@renderer/…`, `@rendering/…`) resolves inside the
  importing app only. An alias that resolves in no app is a violation, not a
  fallback into a sibling app or a package.

The checker runs its fixture graphs via `npm run test:architecture`. Adding an
architecture exception means editing the checker's allow-list with a reason and
removal owner; unused entries fail so the allow-list can only shrink.

`feature-isolation` and `feature-cycle` are hard errors and must never be
allow-listed. Cross-feature composition belongs in screens and the shell. Every
architecture violation must be covered by an exact frozen allow-list exception
or removed; unused exceptions fail the check.

## Workspace Layout and Package Boundaries (issue #223, parent #219)

`package.json` declares an npm `workspaces` field covering `apps/*` and
`packages/*`; `npm ci` resolves the whole tree from the single authoritative
`package-lock.json`. The workspace root is the root package and is not itself a
workspace member. `packages/ndi-native`'s native build scripts
(`build:ndi-native`, `clean:ndi-native`, `rebuild:ndi-native`) are unaffected by
workspace support.

Eighteen packages exist today, each following the same convention:
`packages/<name>/src/index.ts` is its only public entry point (deep imports
from outside the package fail `package-public-entry`), and internal files
import each other with relative paths, never via the package's own
`@lumacast/<name>` specifier. The single asset exception is a stylesheet the
export map names by subpath, `@lumacast/ui/theme.css`; a manifest field such as
`style` or `unpkg` is a bundler hint, not a declaration, and naming a second
TypeScript file in the export map does not publish it.

| Package | Charter |
| --- | --- |
| `@lumacast/kernel` | Dependency-free primitives (`Id`, `createId`, `nowIso`) every other package may depend on. |
| `@lumacast/composition` | The visual-document domain model — decks, slides, elements, themes, overlays, stages, rich text — and the headless scene-normalization contract every rendering surface shares. |
| `@lumacast/automation` | The cue/automation/trigger-binding domain model and the deterministic automation runtime, plus headless cue description for the automation editor UI. |
| `@lumacast/commands` | Keyboard-shortcut definitions and the app-menu command vocabulary, plus headless keyboard-event matching helpers. Modifier matching is exact — an omitted modifier must not be pressed. The two surfaces overlap on twelve chords, so the package also holds the claim registry that keeps one keypress to one action (ADR-0022). `ShortcutActionId`/`AppMenuCommandId` unification is tracked as `TODO(commands-canonical-ids)` in the package. |
| `@lumacast/protocol` | The versioned IPC surface, snapshot patches, the deck-bundle manifest, NDI observability and project-backup contracts, and the runtime codecs that decode them at trust boundaries. |
| `@lumacast/persistence-sqlite` | SQLite-backed persistence: the `CastRepository` store, schema migrations, fixtures, and deterministic test-support helpers. |
| `@lumacast/engine` | The authoritative NDI output runtime: sender lifecycle, frame/audio pipeline, and diagnostics. The Electron-shaped host process/IPC proxy stay as shims in `apps/cast/main/ndi`. |
| `@lumacast/playback` | Headless playback decisions: overlay lifecycle, presentation-layer transitions, playlist adjacency, and deterministic media-residency prediction (`resolveMediaResidencyPlan`). DOM media-element lifecycle, cache execution, and IPC/NDI wiring stay in the app-side provider. |
| `@lumacast/canvas` | The Konva render/editing layer: scene-node components, stage editing/marquee/viewport interaction, image/video resolution, inline text editing, and the shared image-cache / video-pool residency mechanisms consumed by renderer surfaces. The only package permitted to import react/react-dom/konva/react-konva. |
| `@lumacast/ui` | Shared, domain-agnostic UI primitives every app may reuse (class-name helpers, buttons, segmented control, typography, empty state) plus the shared Tailwind theme at `@lumacast/ui/theme.css`. React and React DOM are in bounds; Konva, React-Konva, and Electron are not, and it depends only on `kernel`. |
| `@lumacast/selection` | Domain-agnostic collection selection, grouped ordering, and batch-action primitives for React surfaces (ADR-0117). |
| `@lumacast/suite` | The suite model: the managed-app registry, release-version rules, release-catalog and updater-metadata parsers, installer artifact selection, and the app-state derivation LumaCloud renders. Renderer-safe. |
| `@lumacast/markers` | Timed lyric-cue interchange (CSV/LRC/SRT parsing and formatting, timestamp helpers) shared by Cast's audio-sync markers and Chord's lyric-video import/export. Renderer-safe. |
| `@lumacast/desktop` | Main-process helpers shared by the apps: window chrome, the secure main-window factory, and bounded JSON request parsing. Main-process only. |
| `@lumacast/photo-model` | The Flux photo domain model: adjustment vocabulary, recipe/crop/patch schemas, and the supported import formats. Renderer-safe and headless. |
| `@lumacast/photo-imaging` | The headless photo imaging runtime: inspection, the render pipeline, auto-tone analysis, and the render worker pool. Main/Node only. |
| `@lumacast/photo-library` | The photo library service layer: store, import/export managers, preview cache, and the command surface Flux drives. Main/Node only. |
| `@lumacast/ndi-native` | The native NDI sender/receiver bridge (native addon), governed by the engine-session rule above rather than the headless-source rules below. |

Every package has a README with its purpose, public API, invariants, and
dependents (`packages/<name>/README.md`); the persistence README also carries
the migration-authoring rules. Large modules are split by domain behind a
stable public entry so the package API does not change: `protocol` keeps
`codecs.ts`, `action-schemas.ts`, and `deck-bundles.ts` as the entry points over
`codecs-*.ts`, `action-schemas-*.ts`, and `project-backup-*.ts`; `commands`
assembles `ACTION_METADATA` from per-domain `action-metadata-*.ts` tables under
the `ActionId` union in `action-ids.ts`; `persistence-sqlite` composes slide
reads (`slide-reads.ts`) and writes (`slides.ts`) as separate method groups.

Rich text rendering inside `@lumacast/canvas` keeps Konva `sceneFunc`s paint-only.
`SceneNodeText` precomputes wrapped lines, per-piece advances, and baseline
metrics in React memos, then invalidates that prepared layout on content,
geometry, style, auto-fit, and font-availability changes. Font availability is
tracked by a renderer-side epoch sourced from `document.fonts.ready` plus the
`loadingdone` event so text first measured against fallback fonts is laid out
again once the real face resolves.

The Show page has one browser composition: playlist entries appear as tabs in
the header, and the selected item's slides render below in the user's Grid or
List view. `useDeckBrowserView` no longer selects among current, tabs, and
continuous playlist layouts; the continuous browser subtree and its cross-item
slide actions are removed. Grid/List remains a renderer preference under
`lumacast.slide-browser-mode.v1`. On first load, the workbench copies a valid
Grid/List value from the retired `lumacast.deck-browser-preferences.v1` JSON
record when needed and then deletes that legacy key. See ADR-0030.

Browsing a different playlist leaves Program on its live item and slide.
Taking a slide or clearing the output changes Program. Removing its playlist
row keeps the item live directly, while deleting the item clears Program.

Renderer playback/rendering splits responsibility at two narrow seams:

Canvas selection is shared between the editable stage and layer list and uses
the existing batch element/history commands. Collection multi-selection is
transient renderer state, scoped to its list independently of the active
editor item or live output. Modifier clicks select without taking content.
Group reorders preserve selected members' relative order and use existing
per-item persistence APIs; a failed operation stops the batch. Dragging pauses
while a reorder persists, and an external reorder invalidates a pending drag.
The multi-selection inspector exposes common operations instead of editing
only the primary object's text or video properties.

- `SceneStage` has separate editable and read-only variants. Only the editable
  variant subscribes to the element-editing context and `useSceneStageEditor`;
  read-only thumbnail, monitor, and NDI capture surfaces render the same scene
  tree without pulling in selection, marquee, transform, or inline-text state.
- Shared UI primitives in `apps/cast/renderer/components` are built on Base UI
  (`@base-ui/react`) for behaviour, keyboard interaction, focus management,
  and ARIA, behind the components' existing exported APIs; overlays portal
  into `#overlay-root`, carry the `data-popover-content` /
  `data-context-menu-owned` markers, and register with the workbench overlay
  stack. Colour comes from twelve semantic tokens over 26 base values in
  `theme.css`, with states as opacity modifiers (ADR 0033).
- Inline text editing renders through the DOM (ADR 0032). While an element is
  being edited, `SceneNodeText` draws only its background (`hideText`) and the
  editor's `contentEditable` renders the text visibly inside a frame on the
  element bounds, so text, caret, and selection share one layout engine. The
  frame's vertical alignment is a flexbox rule that reproduces the canvas's
  in-box alignment and overflow placement without measuring anything; the
  auto-fit size is the canvas's own `computeAutoFitRichTextFontSize`. A text
  box grows around text taller than itself, live and on commit
  (`fitTextElementToBody`), and never shrinks below its authored height.
- Image/video elements can author a normalized source `crop` and destination
  `cropFrame` rectangle (ADR 0050). `useSceneStageMediaCrop` in
  `@lumacast/canvas` owns Command (macOS) / Control (Windows/Linux) transformer
  gestures: corners retain the initial frame ratio and edge handles change one
  axis. The initial source-to-canvas mapping stays fixed while frame bounds
  change, including rotated/flipped media and asymmetric letterbox margins.
  Ordinary transforms retain the existing resize behavior. One completed crop
  commits frame geometry and crop fields through element history; missing
  media metadata blocks cropping. `SceneNodeMedia` applies both rectangles to
  sources and proxies on every output surface. Payload JSON carries them through
  persistence, undo, duplication, and bundles without a schema migration;
  explicit null clears a theme-inherited rectangle.
- `CanvasProvider` consumes a stable presentation-layer set (content visibility,
  media/video layer assets, and overlay membership/order) and builds the base
  layered program scene from that discrete set only.
- `MediaResidencyBoundary` sits below `SlideProvider` and above the renderer's
  media consumers. It translates headless `@lumacast/playback` residency tiers
  into renderer execution: mounted surfaces hold T0 hard refs through
  `useKImage`, adjacent/armed image sources acquire advisory `warmImage`
  handles with T1 grace / T2 priority, and predictable video paints acquire a
  bounded set of dedicated `warmVideoClaim` prerolls plus a shared-layer
  `warmVideoSource` pool. Plan replacement releases abandoned warms instead of
  letting speculative work finish.
- `PlaybackProvider` publishes dissolve timing and opacity through a separate
  program-output-only context. `useProgramOutput()` applies per-element overlay
  alpha at the final program monitor / audience-feed consumption point, so
  overlay fades rerender only those consumers while preserving the existing
  per-element compositing semantics.
- `PlaybackProvider` is mounted above the screen router and owns the persistent
  audio element plus the retained layer-video source. Resource tabs and editor
  pages only subscribe to those transports, so navigation cannot replace their
  playback clocks. Waveform and filmstrip analysis use their own bounded,
  source-keyed jobs and likewise outlive a tab subscriber.
- `packages/canvas/src/image-cache.ts` now enforces two distinct residency
  classes for images:
  - hard/soft paint safety (`retainImage`, `reserveImageEntry`) that must never
    blank mounted output;
  - advisory T1/T2 speculative residency (`warmImage`) whose own candidate pool
    has an independent 128-entry / 96 MB cap. Hard-pinned T0 output and T1
    grace windows are exempt from that sub-budget; only the evictable T2 pool
    reconciles under pressure.
- `packages/canvas/src/use-k-video.ts` owns the renderer-side video pool. Live
  transport video uses one shared `HTMLVideoElement` per `src`, retains it
  across surface churn, and retires up to two released warm layer entries for
  zero-seek re-adoption. Predictable non-transport video preroll uses up to two
  one-shot dedicated warm claims keyed by surface + element identity; claims are
  consumed in layout, never reused twice, and keep autoplay/mute/loop/rate
  isolated from the eventual per-surface playback element.
- Editable stage callbacks read current element geometry and selection from
  render-body refs rather than effect-written refs so the rAF-batched draft
  buffer stays same-frame fresh without re-churning handler identity on every
  draft flush.
- Scene-building stays provider-independent: `buildRenderScene`,
  `buildThumbnailScene`, and `buildResolvedRenderScene` accept an optional
  source→proxy lookup, and Konva media/background painters prefer the proxy
  derivative while the full source is still loading. Arbitrary jumps therefore
  paint the managed `thumbnailSrc` immediately and swap to the full source
  without blanking the scene once the full decode completes. Thumbnail / list
  (`T3`) surfaces stay derivative-only and never instantiate full-resolution
  image cache entries or full `HTMLVideoElement` decodes.
- Media whose file cannot be read is reported, not silently dropped
  (ADR-0018). `packages/canvas/src/missing-media-placeholder.tsx` is the single
  painter for that state — a theme-adaptive muted-red field with a warning
  glyph and a `MISSING MEDIA` label — used by both `SceneNodeMedia` and
  `SceneSlideBackgroundMedia`. `MISSING_MEDIA_SURFACES` limits it to
  `deck-editor`, `monitor`, and `list`: `show` (the surface NDI captures),
  `stage`, and the `ndi-*` surfaces keep painting transparent so a fault report
  never reaches a live output. A loaded proxy derivative always suppresses it.
  The two DOM thumbnail components report the same condition with the theme's
  error tokens and the same "Missing media" copy.

`tool/check_electron_architecture.mjs` walks `packages/*` and enforces, as
hard errors that are never allow-listable:

- No package may import anything under `apps/` — packages may not depend on
  an application.
- A package must not import React, React DOM, Konva, React-Konva, or Electron
  — packages are headless domain/platform code, except `@lumacast/canvas`,
  which may import react/react-dom/konva/react-konva (never Electron), and
  `@lumacast/ui`, which may import react/react-dom but never konva/react-konva
  (Electron stays banned for both).
- A persistence package (name starting with `persistence`) must not import
  renderer code.
- Package imports must go through the package's public entry point
  (`packages/<name>/src/index.ts` or `packages/<name>/index.ts`), plus a
  stylesheet the export map names explicitly (e.g. `@lumacast/ui/theme.css`);
  deep internal imports fail, and naming a second TypeScript file in the export
  map does not publish it.
- Package-to-package dependency direction is a default-deny allow list keyed
  by package name (`PACKAGE_DEPENDENCY_DIRECTIONS` in the checker), recording
  the directions decided in issue #219: kernel depends on nothing and
  everything may depend on it; composition depends on kernel; automation
  depends on kernel and composition; commands depends only on kernel;
  protocol depends on kernel, composition, automation, and commands;
  persistence-sqlite depends on kernel, composition, automation, and
  protocol; engine depends on kernel, composition, protocol, and ndi-native;
  playback and canvas each depend on kernel, composition, and protocol, while
  ui depends on kernel only. An unlisted package name starts with zero
  permitted package dependencies.
- Cycles between packages are forbidden and must be removed, never
  allow-listed.

Each rule is also proven by a committed fixture scenario under
`tool/fixtures/electron-architecture/scenarios/packages/` and
`scenarios/application/`, run via `npm run test:architecture`.
