# LumaCast architecture

Per-app architecture for `apps/cast` and the packages it is built on (NDI output, persistence, agent runtime, MCP host, media, themes, migrations). Shared layering rules are in [../ARCHITECTURE.md](../ARCHITECTURE.md).

## NDI Telemetry and Observability Contracts

- Main retains the latest admitted NDI preferences and saves them before
  replying to an update request. The utility process reports when the sender
  configuration changes so GPU output can refresh. Main writes and syncs a
  unique temporary file beside the saved configuration before publishing it by
  rename. A process interruption during the write leaves the last complete
  configuration in place.
- Each enabled NDI output (audience, stage, and two for added channels) has a sandboxed offscreen Chromium window
  rendering the shared `SceneOutputStage`. The workbench sends bounded scene,
  binding and timestamped layer-video controls through `publishNdiGpuScene`;
  its renderer no longer reads or clones video pixel buffers. The output
  preload exposes only scene subscription and readiness acknowledgement.
- Main retains Chromium shared textures in a bounded queue: one native
  submission and one newest waiting texture per output. Scene revision changes
  and output disable discard waiting textures immediately; an active native
  submission keeps its lease until completion. These invalidations are not
  counted as backpressure drops. The native NDI utility
  process imports macOS IOSurfaces through Mach ports, Windows D3D textures
  through duplicated handles, and Linux DMA-BUF planes through an owner-only
  Unix socket. Native handles never enter renderer IPC. Only the workbench may
  publish scenes, and output-window acknowledgements must match its webContents.
- A main-process decoder validates Chromium texture metadata and translates
  Electron's platform-specific `handle` into the existing native export shape.
  It accepts only full-size BGRA/RGBA frames and bounded platform handles;
  malformed modern handles cannot fall back to legacy metadata. This boundary
  preserves the original texture lease and makes no JavaScript pixel copy.
- Readback, alpha handling and NDI submission execute on native workers.
  macOS uses Metal for Rec.709 UYVY/UYVA conversion; Windows/Linux read native
  BGRA/RGBA and use the SDK's colour conversion. Two native buffers preserve
  asynchronous send ownership. Static scenes replay the native cache; sender
  rebuilds force a new Chromium paint. Opaque output composites over black;
  Windows copies premultiplied RGB into opaque BGRX/RGBX and sets the fourth
  byte to 255 in a single pass, avoiding a separate alpha-normalization pass.
- A texture lease is released only after native input readback completes or
  the utility process exits. Submission timeout kills the reader before lease
  release. Shutdown waits for active leases before destroying output windows.
  Native failures appear in engine diagnostics. There is no renderer CPU
  capture fallback; legacy frame contracts remain for tooling and blackout.
- Advisory take and pipeline telemetry is sanitized by the engine before
  aggregation. Scene revisions identify capture attempts; accepted releases
  describe native sender acceptance, not downstream display. Pixel-byte and
  JavaScript cache-copy counters remain zero for shared-texture submissions.
- Chromium paints at 30 fps and the engine replays static frames at the existing
  interval. Native frames remain 30000/1001 progressive, with `clock_video=false`.
  Capture refreshes coalesce by scene revision and take session/sequence, including
  after acceptance or timeout. Repeated playback-clock updates do not restart
  painting or reset the five-second retry budget. Sender invalidation and output
  re-enable explicitly force a fresh refresh for the current committed scene.
  See ADR-0049 for platform ownership and the superseded capture policy.
- Web Audio remains the audio sample clock and both audio/video frames retain
  NDI synthesized timecodes. Each enabled output normally receives planar PCM
  over its own versioned port directly from the AudioWorklet to the NDI utility
  process, bypassing renderer and main-process event loops that can be busy
  during a slide change. Ports transfer at attachment; each output's owned PCM
  buffer is structured-cloned across the utility port. ArrayBuffer transfer
  lists yield an invalid payload at that receiver with Electron 44 (ADR-0021).
  The utility validates the handshake, output, numeric
  bounds, and exact planar byte length before submission. Until a port is ready,
  or after it fails, only that output uses the existing renderer -> main ->
  utility IPC route; ready outputs are never duplicated on the fallback route.
  Each native NDI sender then owns a dedicated audio submission thread whose
  bounded FIFO applies backpressure instead of dropping or reordering samples,
  and sender teardown drains that FIFO before destroying the shared NDI handle.
  Native `clock_audio` remains disabled, so transport and execution isolation do
  not introduce a second timing source.
- Slide/take latency correlation is scoped by the target output item/playlist
  entry, not by slide id alone. `SlideProvider` records the intended
  `activate`/`take` plus the truthful reason available at that boundary today
  (`sequential`, `jump`, or `crossItem`); the GPU scene publisher leases that
  correlation to the first matching sender attempt and consumes it only after
  the matching accepted `frameReleased`. Repeated takes on an already-live
  slide therefore force one fresh send attempt even when the scene signature is
  unchanged.
- Renderer observability remains always-on through
  `apps/cast/renderer/features/observability/observability-runtime.ts`. The canvas
  collector records visible-only rAF cadence plus threshold events with the
  context it can actually observe (visibility, mounted canvas/video counts, and
  workbench mode). It does not claim element- or surface-level attribution it
  does not have.
- The "Source playback" and image-cache panels expose only counters backed by
  current APIs: DOM video residency/ready-state/drop stats plus canvas
  image-cache entry totals, evictable bytes, and warm-residency counters
  (active T1/T2 entries, in-flight warms, retain hits, cancellations, and
  wasted speculative decodes). The video pool reports shared-layer counts plus
  warm resident / in-flight / issued / hit / miss / wasted counters. The
  renderer still does not expose a global derivative-file registry view;
  derivative generation remains a main-owned cache concern from issue #236.
- Main-process system metrics are sampled lazily on first use and use a
  monotonic event-loop-lag sampler. The reported p95/max are over the current
  rolling window, not a lifetime wall-clock maximum.

## Renderer Bootstrap and State Subscription Boundaries

- The application shell renders before the initial project snapshot resolves.
  `AppProvider` starts the asynchronous load and exposes loading/error state;
  `AppLayoutContent` owns the loading, retry, and ready branches. Database open
  or migration work therefore does not block creation of the Electron window.
- NDI output capture is behind a lazy `NdiOutputsGate`. Scene publishing and its
  canvas/Konva dependencies mount only while an output is enabled, and disabling
  all outputs releases the capture/audio resources again.
- Scene-stage entry points are lazy boundaries. Production chunking keeps Konva
  and React-Konva out of the initial renderer entry and loads them with editor,
  preview, or output-capture surfaces that actually render a stage.
- Root application state is selector-based. `AppProvider` wires IPC and system
  subscriptions into the Zustand app store; `useCast`, `useNdi`, live-output,
  diagnostics, theme, and status selectors expose narrow subscriptions rather
  than a single changing provider value. See ADR-0010.
- These startup boundaries are architectural, not loading decoration: shell UI
  must remain usable while snapshot work is pending, and importing a stage or
  NDI implementation eagerly from the renderer entry is a regression.

## Renderer / Main / Repository Mutation Boundary

- **Renderer**: React context providers (`AssetEditorProvider`, `NavigationProvider`, etc.) handle UI state and staging.
- **Preload**: `contextBridge.exposeInMainWorld('castApi', api)` exposes typed IPC methods.
- **Main IPC**: `safeHandle` wrappers validate inputs and delegate to the async
  `PersistenceServiceLike` port or main-owned services such as media-derivative
  generation.
- **Persistence utility process**: `PersistenceHostDispatcher` accepts only the
  explicit `CastRepository` method vocabulary, executes calls FIFO, and owns
  repository construction, migrations, SQLite access, restore, and close.
- **Repository**: `CastRepository` stays synchronous and Electron-free inside
  `@lumacast/persistence-sqlite`; it performs SQLite operations transactionally
  and returns `SnapshotPatch`.

**Rule**: Only persisted database IDs may enter repository operations. The renderer must resolve temporary staged IDs via `resolveThemeIdForMutation` before calling any IPC method that consumes a theme ID.

### Persistence Utility-Process Lifecycle (issue #241, ADR-0014)

- `apps/cast/main/index.ts` forks `persistence-host.js` after Electron is ready, then
  registers IPC and creates the window immediately. It does not await database
  opening or migrations; `PersistenceServiceProxy` queues pre-ready calls in a
  monotonic FIFO and sends them only after the host reports ready.
- Commands use a closed, typed method vocabulary and structured-clone-safe
  arguments/results. The host dispatcher runs one repository call at a time,
  so no later call observes a transaction in progress. Calls are never replayed:
  a send failure or unexpected utility-process exit rejects all queued/in-flight
  work, enters a fatal state, and requires an application restart.
- Initialization, migration, validation, and restore progress cross a one-way
  preload event. Main retains the latest persistence progress and replays it
  when preload subscribes, so work reported before window creation still resets
  the renderer's 15-second snapshot inactivity watchdog. While `getSnapshot`
  is pending, main emits a five-second heartbeat independently of synchronous
  host-side snapshot assembly, preventing healthy large reads from appearing
  inactive. Restore completion clears its status. Main performs
  backup trust-boundary validation in bounded asynchronous row batches before
  forwarding the validated document to the utility process.
- Normal application quit stops accepting new calls, drains the dispatcher,
  and calls the repository's idempotent `close()`. An active restore is part of
  that FIFO drain. If acknowledgement takes more than two seconds, main hides
  the application windows to preserve bounded UI quit behavior but keeps the
  process alive until the host safely completes promotion, closes SQLite, and
  acknowledges shutdown; it never force-kills an active restore.
- Project backups and snapshots still cross the utility-process boundary as
  structured-cloned values. This removes SQLite, migrations, and restore work
  from the main event loop, but cloning a very large payload can still incur a
  bounded main/host serialization cost; streaming is deferred.

## Agent Action Dispatch (ADR-0037)

- The in-app assistant runtime and the MCP server both live in main and neither
  touches the repository. They send an `AgentActionRequest`
  (`packages/protocol/src/agent-actions.ts`) to the renderer over
  `AGENT_ACTION_EVENTS.request` and receive exactly one `AgentActionResponse`
  back through the `agentRespondAction` RPC, decoded at that boundary with
  `decodeAgentActionResponse`. `apps/cast/main/agent/action-broker.ts` correlates the
  two; `getAgentActionBroker()` in `apps/cast/main/ipc.ts` publishes the instance.
- `apps/cast/renderer/application/agent/use-agent-action-dispatcher.ts` is the single
  execution gate. It processes requests sequentially, checks permission,
  flushes the active editor's staged edits before any write, executes — via
  `window.castApi` for `site: 'main'` actions and renderer contexts for
  `site: 'renderer'` actions — and answers. Mutations that return a
  `SnapshotPatch` go through `useCast().mutatePatch`, so agent changes share
  the user's undo history. Undo, live-show verbs, and `enqueueStoreWork`'s
  mutation ordering are all renderer-owned, which is why execution is too.
- `packages/protocol/src/action-bindings.ts` maps each `ActionId` to its RPC
  method and argument order (`ACTION_RPC_BINDINGS`) or to its renderer
  parameter shape (`RendererActionParams`). A compile-time assertion fails the
  build when an action id has neither. Element grouping/alignment/distribution,
  rich-text editing, and slide/contact-sheet rendering (`element.group`,
  `element.ungroup`, `element.align`, `element.distribute`,
  `element.setRichText`, `slide.render`, `slide.renderContactSheet`) execute in
  the renderer against the canvas context and the slide-image pipeline in
  `rendering/slide-render-host.tsx`. Still captures use their own paused
  video decoders. Once both a source and its fallback fail, the host captures
  the missing-media placeholder without waiting for the render timeout.
- A `broadcast` action always prompts while an NDI output is enabled, whatever
  the principal's permission matrix says, and that interlock prompt withholds
  "Always allow". Agent-facing media references are asset ids and are resolved
  to the snapshot's managed `src` before the RPC call; mutation results are
  reported as changed ids, never as raw patches.
- `beginHistoryBatch`/`endHistoryBatch` on the app store collapse a batched
  agent turn into one snapshot history entry. Begin calls nest; only the
  outermost end commits.

## In-App Agent Runtime (ADR-0038)

- `apps/cast/main/agent/agent-runtime.ts` runs the assistant's model loop in main,
  on the user's own provider key (`AgentCredentialStore`, OS keychain via
  `safeStorage`). The renderer drives it over the `agent:*` RPCs and renders
  the `AgentThreadEvent` stream that arrives on `AGENT_EVENTS.threadEvent`; it
  never holds a credential and never opens a provider connection.
  `agentSendMessage` returns a `runId` immediately — a run outlives the panel
  that started it, and one thread may have only one run in flight.
- Provider adapters remain a main-process boundary. OpenCode Zen defaults to
  `https://opencode.ai/zen/v1`, reads its live `/models` catalog, and enriches
  those IDs with public Models.dev display/capability metadata. Its catalog is
  mixed-protocol: GPT/Grok/Muse use Responses, Claude/Qwen use Messages,
  Gemini uses `streamGenerateContent`, and the remaining models use Chat
  Completions. The API key is sent only to the selected Zen endpoint, never to
  Models.dev.
- Groq is a first-class OpenAI-compatible provider. Its adapter uses
  `https://api.groq.com/openai/v1` for chat requests and the live model catalog;
  its API key follows the same main-process credential boundary.
- Model catalogs are normalised in the adapters, not in the UI. Every
  `AgentModelInfo` carries a display `label` (the catalog's own name where
  the provider has one — Anthropic `display_name`, OpenRouter `name`,
  Models.dev `name` — otherwise `prettifyModelId`), an `isFree` flag (zero
  catalog pricing, or an OpenRouter `:free` variant), and a best-effort
  `vendor` from `inferModelVendor` (id prefix, Models.dev npm package,
  catalog name, model family). The renderer keys vendor logos
  (`apps/cast/renderer/features/agent/model-vendor-logo.tsx`, bundled
  `@lobehub/icons-static-svg` marks) off `vendor` and never parses ids
  itself. `AgentConfig.composerModels` is the per-provider shortlist the
  Assistant settings curate for the chat composer's model picker; an empty
  list means the whole catalog.
- Assistant connections coexist, one encrypted credential per provider. Settings
  edit each provider independently in a provider/endpoint/key row; choosing a
  default model changes the provider/model pair, not the saved connections.
  `AgentConfig.providerBaseUrls` preserves custom endpoints per provider, with
  the legacy `baseUrl` used only for its original provider. Runtime, validation,
  and catalog requests resolve the endpoint for the actual thread provider.
  Catalog sections and the chat picker group models by connected provider and
  keep saved shortlist IDs selectable while catalog metadata is unavailable.
- Main shares and persists catalog metadata in `agent-model-catalogs.json`
  (`ModelCatalogCache`, ADR-0041). Fresh entries are reused for one hour;
  expired entries remain available for display while a shared background
  request refreshes them. Explicit refresh bypasses freshness, and credential
  changes invalidate both saved entries and in-flight cache writes. Custom
  endpoints have separate entries. This cache contains no credentials or
  permission grants. OpenRouter availability is checked against a fresh,
  successful catalog; refresh failures mean `unknown`, never `not-found`.
- Chat Completions requests have a 60-second inactivity deadline through stream
  consumption, reset by text, reasoning, tool deltas, or terminal metadata.
  Empty, interrupted, truncated, and refused responses finish with errors;
  incomplete tool batches are cancelled without execution. OpenRouter tool
  requests require routes that support their parameters. Runs log provider,
  model, duration, turn count and terminal reason without message content.
- The chat popup (`apps/cast/renderer/features/agent/chat/`) never shows a tool
  call's raw arguments or result. `tool-call-summary.ts` turns each
  `tool_call` part into one narrated line — "Listing playlists…" while it
  runs, "Found 4 playlists: …" once settled — from the action's
  `ACTION_METADATA` title and the result's shape; consecutive calls collapse
  into one "Worked for Ns · N steps" group, and a "Thinking…" ticker covers
  the gaps. Assistant text renders as Markdown (`react-markdown` + GFM) with
  raw HTML escaped and links rendered inert, since the renderer has no
  external-URL channel (ADR-0007).
- Tools are generated from the canonical action registry
  (`buildActionToolDefinitions`), so a model sees every `ActionId` with the
  same JSON Schema `decodeActionParams` validates against, minus the
  deliberately withheld `project.getSnapshot`, `logs.*` and `clipboard.*`
  actions. An unknown tool name, invalid params, or a `deny` decision from
  `apps/cast/main/agent/permission-policy.ts` is answered as a tool error inside
  main and never reaches the renderer as a request.
- One assistant turn's tool calls run sequentially inside a single
  `broker.beginBatch`/`endBatch` pair, so a multi-action turn is one undo
  entry for the user and each call sees the previous call's result. Tool
  results are capped at 100 KB for the model; the stored message part keeps
  the full value.
- The three filesystem-reading actions (`media.import`,
  `media.replaceSource`, `document.extractText`) bind to dedicated `agent*`
  RPCs that take a raw path, which `PathAuthorizer` checks against the user's
  granted roots in main before anything is read; handlers then use the
  returned realpath. With no granted root they fail regardless of the
  permission matrix.
- MCP client records live in the agent config, not in the MCP host: creating
  one mints a 32-byte token, stores only its SHA-256 (`tokenHash`), and
  returns the token once with a paste-ready `mcp-remote` snippet.
  Both the in-app assistant and a newly created MCP client default to the
  `unrestricted` permission tier (product decision, 2026-09-14) with the
  show-safety interlock left on; Settings → Assistant changes either per
  principal, and its "Copy setup" button emits the connection instructions
  (endpoint, bearer header, Claude Code / `mcp-remote` snippets) for a local
  agent.
  `getAgentRuntime()`/`getAgentMcpService()`/`setAgentMcpService()` in
  `apps/cast/main/ipc.ts` publish both the runtime and the MCP service; see the MCP
  Server section below for the latter.

## MCP Server (ADR-0039)

- `apps/cast/main/mcp/mcp-host.ts` is a third utility process (bundled to
  `out/main/mcp-host.js` alongside `ndi-host.js`/`persistence-host.js`) that
  binds an `http.Server` to **127.0.0.1 only** and speaks MCP Streamable HTTP
  at `/mcp`, using the SDK's low-level `Server` (raw JSON Schema tool
  definitions from the action registry, not hand-authored zod) and one
  `StreamableHTTPServerTransport` session per `Mcp-Session-Id`. It is a
  protocol translator only: it never touches the repository, the filesystem,
  or the agent config, and never auto-restarts after an unexpected exit
  (fail-stop, matching ADR-0014's persistence/NDI hosts).
- Every `tools/call`/`resources/read` a connected client makes is forwarded
  to main as a `call` message over the same `process.parentPort` channel the
  other utility hosts use, and is answered by exactly one `call-result`.
  `McpService` (`apps/cast/main/mcp/mcp-service-proxy.ts`) is the sole resolver: it
  decodes params, resolves the calling client's permissions
  (`resolvePrincipalPermissions`/`decideAction`), and dispatches through the
  **same** `AgentActionBroker` the in-app assistant uses — there is no second
  execution path. Each call runs inside its own `beginBatch`/`endBatch` pair
  (one undo entry per call) and requires an open application window.
- Before any of that, the host itself enforces loopback security: a present
  `Origin` header must name this exact host/port (403 otherwise, DNS-rebinding
  protection), any path but `/mcp` is 404, and a `Bearer` token is required,
  hashed the same way `hashMcpToken` does and compared in constant time
  against the client roster main forwards on `start`/`update-clients` — an
  unknown or missing token is 401. Tokens are never logged.
- Authenticated POST bodies are bounded before SDK validation or new session
  allocation. Cast allows 4 MiB and Flux retains its 1 MiB limit; both reject
  batches above 100 messages, aggregate object keys/array members above 100,000,
  and nesting beyond 64. The shared main-process JSON reader lives in
  `@lumacast/desktop`. A Cast session belongs to its authenticated client;
  another valid client's token cannot reuse it. Failed initialization releases
  transport resources and subscriptions.
- `AgentConfig.mcp.port` (default `43117`, `null` for ephemeral) is the
  loopback port the host tries first; it falls back to an OS-assigned port
  itself if that one is taken and reports the real port back through `ready`.
  Creating, revoking, or re-permissioning a client calls
  `McpService.refreshClients()`, which pushes the new roster to a running
  host without restarting it.
- Resources are read-only projections: `resources/list` advertises only the
  enumerable ones (`lumacast://project/overview`, `lumacast://playlists`);
  parameterized shapes (`lumacast://playlist/{id}`,
  `lumacast://item/{type}/{id}`, `lumacast://slide/{id}[/image]`) are
  readable but not listed, forwarded opaquely by the host and mapped to an
  action only by `McpService`. See ADR-0039 for the full security and
  boundary rationale.

## Automation Runtime Guardrails

- Slide bindings support Activate, Take, and Exit. Before arming new output, `SlideProvider` announces the incoming identity on the automation live-slide event; the headless runtime expires outgoing automation scopes and fires that slide's Exit bindings before the existing incoming entrance bindings. Observing live output also covers unarming and runtime projection changes; identity tracking prevents duplicate exits or an exit on a same-slide retake. Exit automations run globally so outgoing scope expiry cannot cancel their cleanup. RPC, agent-action, and backup codecs accept `slide.exit`; no database migration is needed (ADR-0051).
- `@lumacast/automation` owns automation-run pacing, lifecycle, and revert bookkeeping in the headless runtime (`packages/automation/src/runtime.ts`); `AutomationProvider` in `apps/cast/renderer/features/automation/automation-context.tsx` remains the renderer composition boundary that supplies playback, clock, observability, and status-text ports.
- Looping automations are paced to a minimum inter-iteration interval in the runtime itself. The floor is a deadline pad, not an added delay: authored waits still determine cadence when they already exceed the floor, but infinite loops without a wait must yield often enough to stay cancellable and avoid monopolizing the renderer thread.
- An automation's steps are a tree of cues, waits, parallels and decisions (ADR-0149), stored whole in `automations.steps_json`. A parallel always waits for every branch, a decision follows one path, and a cue with `failurePolicy: 'abort'` stops the whole run. Nothing in SQLite links a step to its cue, so `deleteCue` removes its steps in the same transaction.
- The runtime reports a run through the optional `onProgress` port and keeps no history. `automation-progress.ts` keeps the newest run per automation outside React, so a countdown re-renders only what shows it.
- Run revert bookkeeping is bounded by canonical cue identity, not by every iteration. A run records the first application of each cue object and reverts static inverses in reverse first-application order. This preserves the existing end-state semantics (`Cancel` leaves applied effects live; `Revert` clears them via static inverses) without growing revert cost or memory with loop duration.
- Global lifecycle cancellation is an app-level operator control, not a package concern. The renderer exposes `cancelActiveAutomations()` from `useAutomation()` and wires it to the Program panel's automations toolbar. The control cancels active runs only; it does not revert already-applied effects.
- Per-cue playback observability is sampled at the runtime boundary for looping automations: the first iteration still records cue start/completion events, later iterations do not. Failure events remain recorded so runaway loops cannot grow the session log without bound.

## Renderer Navigation and Window-Open Trust Boundary (issue #158, ADR-0007)

- `apps/cast/main/index.ts`'s `createMainWindow()` attaches `will-navigate` and
  `setWindowOpenHandler` to the window's `webContents`; both are deny-by-default.
  `will-navigate` allows only the application's own origin
  (`isTrustedWebContentsUrl` in `apps/cast/main/security.ts`: the exact configured
  development origin in unpackaged mode, or the exact bundled
  `renderer/index.html` path, with view queries preserved) and
  otherwise calls `event.preventDefault()`. The window-open handler always
  returns `{ action: 'deny' }` — no new `BrowserWindow` is ever created from
  renderer-requested navigation — and, only for a URL matching the explicit
  `APPROVED_EXTERNAL_ORIGINS` allow-list in `security.ts` (currently
  `https://github.com`, the Help menu's "Learn more" item), calls
  `shell.openExternal(url)` as a side effect before still returning deny.
- The development URL must be credential-free HTTP(S) on a loopback host.
  Main and NDI-output loaders share `getDevServerUrl`; packaged mode ignores
  the environment setting, and invalid configuration falls back to the bundled
  renderer. The external-origin allow-list remains source-owned and is never
  populated from renderer input or IPC payloads.
- `assertTrustedIpcSender` requires a live owning window/webContents and an
  exact, non-null main-frame identity, then validates both URLs with the same
  renderer policy. NDI readiness also requires the owned output's main frame.
  Present managed-media referrers use this policy; absent Chromium referrers
  remain supported for cross-scheme requests.
- Denial never logs or surfaces the denied URL: both handlers log only
  `describeUrlSchemeForLogging(url)` (the scheme, or `'unparseable'`), since a
  `file:` URL can carry an absolute filesystem path.
- The `cast-media:` privileged scheme (registered in `apps/cast/main/index.ts`,
  gated by `resolveTrustedCastMediaRequest`) is a resource-fetch boundary for
  `<audio>`/`<video>` elements, not a navigation/window-open target, and is
  intentionally not part of either allow-list above. What it resolves is
  described below (issue #159, ADR-0008).
- `fetchLocalFileResponse()` in `apps/cast/main/security.ts` is also the media HTTP
  validator boundary for `cast-media:`. It dedupes only concurrent
  `fs.promises.stat()` calls, emits weak `ETag` / `Last-Modified` validators,
  honours `If-None-Match` / `If-Range`, serves HEAD and byte ranges, and keeps
  validators revalidated against the filesystem on later requests rather than
  holding a stale lifetime cache.
- Renderer process sandboxing (`webPreferences.sandbox`) stays `false`; see
  ADR-0007 for the prerequisites (preload sandboxed-environment audit,
  renderer dependency verification, packaging/signing checks) that would need
  to be satisfied before enabling it.

## Media Library (ADR-0019)

- Imported files are **copied into `<userData>/media`** and the database stores
  a reference to the copy, so a project depends only on files the app owns.
  `apps/cast/main/media-library.ts` (`MediaLibraryService`) owns the directory;
  copies are content-addressed (`<sha256>.<ext>`), written through a `.part`
  file and renamed into place, and cloned copy-on-write where the filesystem
  supports it.
- The stored form is `cast-media://library/<64 hex>[.<ext>]`, resolved relative
  to the library directory. Its pattern admits no separator, `%`, or `..`, so it
  cannot express a path outside the library. `resolveLocalMediaSourcePath`
  exists in two copies — `apps/cast/main/media-source-path.ts` and
  `packages/persistence-sqlite/src/media-source-utils.ts`, because the store
  runs in a utility process — and both check the library branch before the
  generic percent-decode. They must move in step.
- `MediaLibraryService.adopt` sits in front of every media write in
  `apps/cast/main/ipc.ts`: `createMediaAsset`, `updateMediaAssetSrc`, and the relink
  decisions of `finalizeImportBundle`. Sources with nothing to copy (`blob:`,
  `http(s):`, relative, empty, or an existing library reference) pass through
  unchanged.
- **Replace is a true replacement.** `updateMediaAssetSrc` repoints every stored
  reference to the previous source — elements, nested group children, and
  slide/theme/overlay/stage backgrounds — in one transaction, and returns a
  patch covering all of them, so replacing a lost file repairs the slides that
  lost it. `preserveMetadata` keeps the metadata columns for the adoption pass,
  where the bytes are unchanged.
- **Adoption** (`adoptExistingAssets`) copies pre-library assets into the
  library in the background, starting when the renderer subscribes, emitting
  each repoint as a patch the renderer applies so its snapshot — and undo —
  stays in step. Sources whose file is already gone are left alone and read as
  missing media (ADR-0018).
- **Nothing is deleted implicitly.** `reclaim` is explicit, removes only names
  the app writes itself, and mirrors `maskAppSnapshot`'s walk to decide what is
  still referenced.

## Managed Media Capabilities (issue #159, ADR-0008)

- The renderer never holds a filesystem path for managed media. Every media
  source crossing IPC outbound is replaced by an opaque **managed media id** —
  `cast-media://m<32 hex>` — that main mints and resolves
  (`apps/cast/main/media-capability.ts`). The renderer treats it as an opaque URL it
  may render or hand back, and never constructs or parses one.
- Translation is wired once at the RPC dispatch loop in `registerRpcHandlers`
  (`apps/cast/main/ipc.ts`), not per handler: arguments have managed ids resolved back
  to stored sources on the way in (`resolveManagedMediaArgs`) and results have
  stored sources replaced by managed ids on the way out
  (`maskManagedMediaResult`). No repository method knows managed ids exist.
- **Managed ids are not a storage format.** The database stores either the
  legacy `cast-media://<encodeURIComponent(absolutePath)>` form or, for media
  the app owns a copy of, `cast-media://library/<sha256>[.<ext>]` (ADR-0019).
  Either way the stored string is the asset's identity for broken-source
  detection, deck-bundle export/relink, import dedupe, and the v22 migration.
  Managed ids are session-scoped capabilities, not durable identifiers. Inbound
  resolution returns the byte-identical stored string, which is what keeps
  `restoreFromSnapshot` from seeing a spurious change on every media row.
- Media assets persist only truthful, nullable metadata: `width`, `height`,
  `duration`, and `codec` live on the asset row in SQLite and in schema-version
  30 project backups. Unknown or unsupported values stay `null`; they are never
  inferred from file extensions or renderer guesses. `updateMediaAssetSrc`
  clears those columns immediately, and background probes write them back only
  when `WHERE id = ? AND src = ?` still matches so stale async work cannot
  overwrite a replaced source.
- Thumbnails are a **rebuildable main-process cache**, not durable project
  state. `apps/cast/main/media-derivatives.ts` keeps a bounded (max 3) deduplicating
  generation queue and a manifest under `userData/thumbs`, keyed by durable
  asset id plus stored-source fingerprint. Cache entries are invalidated when
  the source path, size, mtime, or decoded thumbnail no longer matches. Project
  backups and deck bundles never include derivative files or the manifest.
- On the first renderer persistence subscription, main adopts legacy media into
  the managed library and then queues every current asset through the bounded
  derivative service. This once-per-process backfill rebuilds an absent or
  cleared cache without requiring the user to visit the media bin, and runs
  after adoption so fingerprints use the asset's final stored source.
  Background completion publishes its ready asset patch through the derivative
  progress event, keeping the renderer snapshot and every thumbnail surface in
  step with the rebuilt manifest. Project-content stabilization treats
  `thumbnailSrc` as a media-row identity field because this session capability
  can change without altering the asset's durable `updatedAt` value.
- The renderer requests derivatives through typed IPC (`ensureMediaDerivative`
  and the bounded `uploadMediaDerivativeFallback` escape hatch) and receives an
  optional `thumbnailSrc` only as another managed-media capability. Main mints a
  fresh capability each session; the renderer never receives a filesystem path
  for either the source or the cached thumbnail. Unsupported image/video
  thumbnail generation on Linux falls back to a one-time renderer upload of
  validated bytes; audio embedded artwork is normalized entirely in main.
- Renderer bin/tile surfaces stay T3-only: they mount only managed
  `thumbnailSrc` derivatives and never decode the full source or construct a
  full `HTMLVideoElement`. Full-resolution warming happens only through the
  renderer's playback-driven residency boundary for image sources that are
  adjacent, armed, or about to cross an item boundary.
- Grants carry a **declared use** taken from the entity that carried the source
  outbound, never from renderer input. `image` and timed media (`video`/`audio`)
  are separate families and cross-family use is denied; within timed media the
  distinction is deliberately not enforced. The protocol handler takes intended
  use from `Sec-Fetch-Dest`, which the renderer cannot forge.
- The id pattern admits no separator, `%`, or `.`, so traversal and encoded
  separators fail the pattern rather than being normalized away. Failures are a
  closed set of reason codes carrying no path, id, or offending string;
  `restoreProjectBackup` calls `revokeAllManagedMedia()` because it swaps the
  database out from under the renderer.
- **Not generalized:** a file the user just picked in a native dialog or dropped
  on the window travels inbound as a raw `cast-media://<encoded path>` string
  (`castMediaSrc` in `apps/cast/renderer/utils/slides.ts`). These are short-lived
  import capabilities, are not renderable, and pass the inbound transform
  untouched — pass one to an IPC mutation and render the `src` that comes back.

## Staged Theme Resolution

- `AssetEditorProvider` maintains `tempToPersistedIdMap` (Map<tempId, persistedId>).
- `pushThemeChanges()` uses a single-flight promise guard (`pushPromiseRef`).
- `resolveThemeIdForMutation(themeId)`:
  1. Checks `tempToPersistedIdMap` for already-resolved IDs.
  2. If the theme is staged or there are pending changes, awaits `pushThemeChanges()`.
  3. Returns the resolved persisted ID or throws if resolution fails.
- All theme-consuming operations (Apply, Create, Reset, Sync) route through this resolver.

## Atomic Item Creation

- `createItem(input)` is the one repository operation for creating a themed or unthemed Presentation or Lyric together with its first slide. `ItemCreateInput = { type: ItemType; title?; themeId?; playlistId?; position?; blankSlideMode? }` — `blankSlideMode` is lyric-only, while collections and libraries do not exist and a new item attaches to a playlist only through `playlistId`/`position` (an ordinary `playlist_entries` insert, not a group membership). It validates title and owner type, theme existence in the table implied by `input.type`, and playlist existence when `playlistId` is supplied.
- Runs in one SQLite transaction:
  1. Creates the owner (presentation or lyric) with explicit `order_index` (dense within that owner table) and its final `theme_id`.
  2. Creates the first slide once, with `background_source` = 'theme' if themed, 'local' otherwise.
  3. Applies theme elements via `applyThemeToElements` (with provenance) when themed; otherwise falls back to the owner type's current default first-slide content (the lyric branch keeps its initial editable lyric text).
  4. Rolls back the owner, slide, and elements together if any validation or write fails — no partially created item is left behind, and nothing is selected or navigated to.
- The optional `playlist_entries` insert (when `playlistId` is supplied) runs as a deliberately separate transaction immediately after: the lightweight SQLite wrapper's `BEGIN IMMEDIATE`/`COMMIT` does not nest, so the row/element transaction above commits first.
- The IPC result is `ItemCreateResult = { itemId, patch }`: the created owner's id is returned explicitly alongside the single `SnapshotPatch`, so the renderer never infers it by diffing entity arrays before/after the mutation.
- Renderer callers — the create-item dialog (`navigation-context.tsx`), app-menu creation (`createPresentation`), and playlist-panel creation (`use-playlist-panel-management.ts`) — call the IPC method once, apply the returned `patch` via `mutatePatch`, and select/navigate using the returned `itemId` directly.
- `createSlide` remains the sole operation for adding a later slide to an existing owner; it is never overloaded with owner creation.
- `saveLyric(input)` creates or updates a whole lyric (title, theme, blank-slide mode, the complete ordered slide list, and for a new lyric its playlist position) in one SQLite transaction and returns `{ itemId, patch }`; the lyric editor saves through it instead of per-slide calls (ADR-0148).

### Runtime lyric blank slides

- A lyric persists only `blank_slide_mode` (`none`, `start`, `end`, or `both`). The renderer projects deterministic start/end slide identities into navigation and output at runtime; no blank slide or blank-slide element row is stored.
- A projected blank linked to a lyric theme resolves the theme background and non-text elements while filtering all text. Without a linked theme it has no background or elements.
- Grid/list thumbnails and automation item-scope lookups resolve identities from `liveSlidesById`, which includes runtime blanks; the authored `slides` array remains unchanged. Generated blanks display an `Auto-generated` badge and stay selectable for output, while drag/keyboard reordering and bulk stored-slide actions exclude them.
- Runtime blanks cannot be reordered, duplicated, deleted, or edited as stored slides. Creation, the lyric library context menu, deck View options, the lyric editor, the active-slide context menu, and the agent action `lyric.setBlankSlides` expose the same configuration. Menus update it immediately through the typed IPC mutation; the editor stages it until Save and confirms discarding changes. Library context menus target their own lyric independently of the active selection.
- The lyric editor reads and mutates only stored slides; runtime boundary blanks never become editable text blocks or stored-slide mutation targets.
- On failure, selection and navigation state are retained.

## Exact-Copy Duplication

### Whole-Item Duplication (`duplicateItem`)
- `ItemDuplicateInput = { type: 'presentation' | 'lyric'; id }`; those are the complete current item families at the type and codec boundaries.
- Generates copy names case-insensitively within the same owner table (`presentations` or `lyrics`).
- Inserts duplicate at `sourceOrder + 1`; shifts only later siblings within the source's own table (`order_index` is a per-table sequence — there is no collection dimension to scope by, since collections do not exist).
- Returns `ItemDuplicateResult = { itemId, patch }`; the patch includes shifted sibling order updates. Callers select `itemId` directly and never scan the snapshot (see ADR-0004).
- Deep-copies slides, elements (new collision-free IDs, preserved `sourceThemeElementId`), and `background_source`.
- Does not reapply or sync the assigned theme.

### Slide Duplication (`duplicateSlide`)
- Preserves `background_source` and recursive `sourceThemeElementId`.

### Theme Duplication
- Creates new temporary theme ID, backing-slide ID, and collision-free element IDs (including nested groups).
- Deep-copies background, gradient stops, elements, nested children, payloads.
- Preserves dimensions and managed-media references; which theme table (`presentation_themes`/`lyric_themes`/`overlay_themes`) the duplicate belongs to is fixed by which table the source came from — there is no `kind` field and no collection to preserve.
- Persisting the draft normalizes IDs/ownership exactly once in one transaction.

## Element Provenance (`sourceThemeElementId`)

- **Schema**: `slide_elements.source_theme_element_id` (nullable).
- **Apply/Reset**: Sets explicit `sourceThemeElementId` on all materialized elements (recursive for groups).
- **Live resolution**: Matches elements by `sourceThemeElementId`; explicit property overrides remain local (ADR-0026).
- **Duplicate**: Preserves `sourceThemeElementId` with new materialized IDs.
- **Detach**: Nulls `sourceThemeElementId` recursively.
- **User-created**: `sourceThemeElementId` = null.

## Background Ownership (`backgroundSource`)

- **Schema**: `slides.background_source` = 'theme' | 'local' (default 'theme' for legacy).
- **Apply/Reset**: Sets `background_source = 'theme'`.
- **Create (first slide)**: 'theme' if themed, 'local' otherwise.
- **Create (later slide)**: 'theme' if owner has assigned compatible theme, 'local' otherwise.
- **Manual edit (`updateSlideBackground`)**: Sets `background_source = 'local'`.
- **Detach**: Sets `background_source = 'local'` on all slides.
- **Duplicate**: Preserves exactly.
- **Live resolution**: Reads the current theme background when `backgroundSource === 'theme'`; preserves local backgrounds.

## Live Theme Inheritance

Linked presentation and lyric slides resolve geometry, styling, and inherited backgrounds from their current theme through `packages/composition/src/theme-inheritance.ts`. The renderer projects staged theme edits into this same read path for editor, thumbnails, live output, and NDI. Theme edits do not require rewriting linked slide rows or pressing Sync.

`sourceThemeElementId` preserves element identity and `themeOverrideKeys` pins deliberate per-property local edits. Authored text remains local. New inherited elements use deterministic IDs. A local background continues to win via `backgroundSource`. Legacy divergences are conservatively preserved as overrides during migration; old storage cannot establish whether a difference was intentional or an outdated copy. See ADR-0026.

`syncThemeToLinkedItems` remains a compatibility operation; its former manual UI is removed. Theme dimensions do not automatically resize existing slides.

## Detach Semantics (`detachThemeFromItem`)

Detachment preserves the currently resolved appearance, clears the owner theme link, sets backgrounds local, and clears element provenance and override metadata. Materialization and unlinking belong to one repository transaction so a failed operation cannot leave a partly detached item. Deleted theme elements must not reappear when detaching. Theme deletion follows the same preservation boundary for linked owners.

## Migration (v22)

- Recomputes `background_source` for legacy slides:
  - No assigned theme → 'local'.
  - Assigned theme missing/incompatible → 'local'.
  - Slide background exactly equals theme background → 'theme'.
  - Otherwise → 'local'.
- Repairs element provenance conservatively:
  - Starts from null.
  - Requires deck slide with assigned compatible theme.
  - Requires exact legacy `<slideId>:<themeElementId>` prefix.
  - Requires extracted ID exists in assigned theme.
  - Leaves unmatched/ambiguous null.
  - Does not guess group-child provenance.
- Idempotent and runs in one transaction.

## Item-Model Migrations (v23–v27, issue #219)

Five migrations destroyed the unified deck-item/collection/library model and
replaced it with the current per-type item model:

- **v23 `drop-collections`**: rebuilds the ten tables that carried a
  `collection_id` (`presentations`, `lyrics`, `talks`, `themes`, `overlays`,
  `stages`, `image_assets`, `video_assets`, `audio_assets`, `actions`, now `automations`)
  without that column, and drops the eight `*_collections` tables outright.
  There are no per-bin folders anywhere in the schema any more.
- **v24 `global-playlists`**: rebuilds `playlists` without `library_id` using a
  deterministic merge order over the dying `libraries`/`playlists` ordering,
  then drops the `libraries` table. Every playlist is now global.
- **v25 `playlist-separators`**: rebuilds `playlist_entries` as a flat,
  `kind`-discriminated row list (`'item' | 'separator'`) and drops
  `playlist_groups`. Item-entry ids are preserved byte-for-byte (live/preview
  selection and armed output key on entry id); separator rows get fresh ids.
  Each former group becomes one separator row carrying the group's name/color,
  followed by its entries, in canonical `order_index`-then-`rowid` order —
  applied identically here, in project-backup restore, and in bundle import.
- **v26 `per-owner-themes`**: creates `presentation_themes`, `lyric_themes`,
  `talk_themes`, `overlay_themes` (no `kind` column, no `collection_id`, each
  with its own `order_index` sequence), distributes rows out of the old
  `themes` table by its `kind`, and — because a theme could be assigned to a
  Talk even though only `'slides'`/`'lyrics'`/`'overlays'` kinds existed —
  **clones** every theme referenced by at least one Talk into `talk_themes`
  under a brand-new id (one clone per distinct source theme, shared by every
  talk that referenced it), including its container slide, its elements, and
  recomputed provenance/background-source on the talk's own slides. `slides`
  is rebuilt with four owner columns (`presentation_theme_id`/`lyric_theme_id`/
  `talk_theme_id`/`overlay_theme_id`) replacing the single `theme_id`, the
  exclusive-arc CHECK is extended to all nine owner columns, and container
  slides' `kind` is rewritten from the old bare `'theme'` to the matching
  per-owner value (`'presentationTheme'`/`'lyricTheme'`/`'talkTheme'`/
  `'overlayTheme'`). Finally `themes` is dropped, and
  `presentations`/`lyrics`/`talks` are rebuilt with `theme_id` retargeted at
  their own theme table.
- **v27 `item-scope`**: renames the automation `scope_level` value `'deckItem'` to
  `'item'`, and densely renormalizes `order_index` (0..n) on
  `presentations`/`lyrics`/`talks` and the four theme tables.

All five run with `PRAGMA foreign_keys` off around their table rebuilds, like
every other structural migration in this system. `LATEST_SCHEMA_VERSION` is
34.

## Migration System (one ordered transactional runner)

- `packages/persistence-sqlite/src/migrations/definitions.ts` is the canonical dense ordered migration list, v1..v37; v1 is the bootstrap. Both a fresh v0 database and any historical database advance through the same `runMigrations` path (`packages/persistence-sqlite/src/migrations/runner.ts`); there is no separate fresh-install schema.
- `PRAGMA user_version` is the sole schema cursor. A database whose `user_version` is newer than the highest supported version is refused (`FutureSchemaVersionError`) before any backup or write.
- An existing database (any table, or a nonzero `user_version`) receives exactly one `VACUUM INTO` backup, `lumacast.bak-v<source>.sqlite`, before its first pending migration. The backup is opened read-only and verified with `integrity_check` and a matching source `user_version`; a failed or unverified backup aborts the migration (`MigrationBackupError`).
- Each migration's `up` and its `user_version` bump commit in one SQLite transaction, so a crash rolls both back and the next start retries from the prior version. FK-off table rebuilds toggle `PRAGMA foreign_keys` around that transaction and restore its prior state afterward.
- Fixtures `schema-v0`..`schema-v34` (later versions are covered by focused migration tests) pin frozen structural fingerprints and convergence coverage for every historical version; they are regression evidence, not a second schema definition. Migrations v1–v22 and their fixtures are frozen and never edited; every schema change since is a new migration.
- See ADR-0005 for the full contract and rationale.

## Snapshot / Bundle Persistence

- `Slide` includes `backgroundSource` (required, not optional).
- `BundleSlide` includes optional `background` and `backgroundSource`.
- Snapshot creation/restore, bundle export/import all persist `backgroundSource`.
- Round-trip tests verify background and recursive element provenance survive restart and snapshot restore. Bundle export/import specifically is covered by `tests/packages/persistence-sqlite/src/theme-provenance.test.ts`: `finalizeImportBundle` re-materializes every imported theme with new element IDs, so it translates each item element's `sourceThemeElementId` through a map from pre-import to newly materialized theme element IDs built during the theme-import pass; an ID that does not resolve through that map (dangling, unknown, or naming a theme not assigned to that item) is written as `null` rather than passed through, since an unresolved ID would otherwise read as "source removed from the theme" and be deleted on the next sync (see ADR-0003).

## Slide tags

- `SlideTag` is project-level metadata in `@lumacast/composition`: `{ id, name, colorKey, order, createdAt, updatedAt }`. Its color key uses the same named palette as playlist separators. A content slide stores at most one nullable `tag_id`; theme, overlay, and stage container slides are not tag targets.
- Tags do not create or modify canvas elements. The renderer resolves `Slide.tagId` against `AppSnapshot.slideTags` and colors the existing slide caption surface. Editing a tag therefore updates every assigned caption through the normal snapshot patch without rewriting its slides.
- `createSlideTag`, `updateSlideTag`, `deleteSlideTag`, and `assignSlideTags` cross the typed IPC boundary and return ordinary `SnapshotPatch` values. Assignment accepts several slide IDs in one transaction. Deleting a tag clears every referencing slide before deleting the definition; the patch contains both the cleared slides and deleted tag.
- Migration v34 adds `slide_tags` and the nullable `slides.tag_id` foreign key. Full snapshots, incremental patches, item/slide duplication, and project backup/recovery all preserve assignments. Project backups restore tag definitions before slides and validate every non-null `tag_id` before touching the active database. See ADR-0034.

## Timers

- `Timer` is a global named entity in `@lumacast/composition` (`packages/composition/src/domain/timers.ts`), not slide-scoped metadata: one of three kinds (countdown, countdown-to-time, elapsed), plus `allowOverrun` (keep counting past zero/the end instead of clamping), a `TimerFormat` (`mm:ss` / `hh:mm:ss`), and an ordered set of colour `thresholds` that recolour any text linked to the timer once its value crosses them.
- Run state (`TimerRunState`: idle/running/paused, `startedAtMs`, `accumulatedMs`) is volatile. It lives only in the renderer's `TimersProvider` and is never persisted — the app is single-window, so there is no cross-window state to share and no restart continuity to preserve.
- The provider ticks and resolves every timer's `TimerReading` (`resolveTimerReading`) from its config and run state. Readings reach the canvas through `BindingValue.timerReadings` (keyed by `Timer.id`), which replaces the old per-binding `armedAtMs`.
- A text element links to a timer by id (`TextBinding.timerId`; inspector tab "Text link", formerly "Binding"). `useResolvedText` looks up the reading for `kind: 'timer'`: no reading (never linked, or the timer was deleted) renders `--:--`; an active threshold's colour overrides the text fill.
- The Timers panel, a tab in the program panel, is the only control surface: create/rename/duplicate/delete timers, edit kind-specific fields and thresholds, and start/pause/reset. `timer.create`/`timer.update`/`timer.delete` are ordinary main-process mutations returning a `SnapshotPatch`, mirroring `slideTag.*`. `timer.start`/`timer.stop`/`timer.reset`/`timer.resetAll` are renderer-executed actions (ADR-0037) against the provider's state, reachable from the agent/MCP layer without a main-process round trip.
- Migration v36 adds the `timers` table and converts legacy `TextBinding` timer fields (`timerDurationSeconds`/`timerFormat`) into a real `Timer` row plus a `timerId` link, one row per distinct (duration, format) pair. The scan covers only `slide_elements.payload_json`: themes, overlays, and stages have no `elements_json` column of their own and store their elements as `slide_elements` rows against a synthetic container slide, so that one table already holds every owner's bindings. The migration also retires the old stage-arming clock (`resolveStageArmedAt`, a single global `armedAtMs` set on stage take) that every timer binding previously shared, with no per-timer controls. See ADR-0042.

## Project Backup (format v3)

- A project backup is a separate, complete recovery artifact (issue #145), distinct from deck bundles: it serializes the entire application state, not a selection of items. Managed media files are never copied — only their `src` references are recorded.
- Envelope (`ProjectBackup`): `{ format: 'cast-project-backup', version: 3, schemaVersion: 37, tables }`. `schemaVersion` is the source `PRAGMA user_version`; schemas 30–36 are normalized on import to add media metadata, playback schedules, theme override keys, the post-Talk schema, slide-tag defaults, the lyric blank-slide mode, timers, and `playlists.icon: null` (schema 37) as needed. There are no settings/preferences tables, so migration/schema metadata is carried by `schemaVersion` alone. The envelope carries no timestamp, so two exports of unchanged data are deeply and byte-for-byte identical.
- `PROJECT_BACKUP_VERSION` is 3. `tables` contains 20 application-owned tables — `presentations`, `lyrics`, `slides`, `slide_elements`, `slide_tags`, `playlists`, `playlist_entries`, `image_assets`, `video_assets`, `audio_assets`, `overlays`, `presentation_themes`, `lyric_themes`, `overlay_themes`, `stages`, `cues`, `actions`, `action_steps`, `trigger_bindings`, `playback_schedules` — with no Talk, library, playlist-group, collection, or unified-theme tables. `playlist_entries` rows are flat and `kind`-discriminated (`'item' | 'separator'`). Every row field is constructed explicitly from the SQL columns in deterministic order (`ORDER BY created_at ASC, id ASC`); JSON-valued columns are serialized as raw JSON strings.
- **Version 1 backups (schemaVersion exactly 22) are imported via migration replay**, not a hand-written transform: `restoreProjectBackup` validates the frozen v1 contract, materializes it in a throwaway SQLite database at schema 22, and replays the real migrations v23–v37 before feeding the result through the ordinary v3 restore path. `validateProjectBackup` remains current-format-only and rejects version 1 with an "older app version" message.
- **Category decision (issue #215, parent #116/#153): this family is a serialization contract, not a persistence DTO**, and lives in `packages/protocol/src/project-backup.ts` (`ProjectBackup`, `ProjectBackupTables`, and the seventeen `ProjectBackup*Row` interfaces). #153 classified it as the textbook persistence-DTO candidate on shape alone (snake_case fields mirroring SQL columns verbatim) and set out to move it to `app/database/dto/`. That is architecturally impossible: the family is consumed as a type-level dependency by `app/core/deck-bundles.ts` (`validateProjectBackup`, `ProjectBackupTableKey`) and by the IPC contract (`app/core/ipc.ts`, `app/main/ipc.ts`, `app/main/preload.ts`, `app/main/deck-bundle-archive.ts`) as well as by `app/database/store.ts`, and `core-purity` categorically forbids `app/core` from importing `app/database`. Shape alone does not decide the category — the deciding fact is which zones hold a type-level dependency on it; a shape mirroring SQL columns that only the database layer ever names would belong in `app/database/dto/` instead. `app/contracts/` is the correct home because it is the neutral runtime-decode boundary every zone may already import (issue #149), and it must not import `app/database`, `app/main`, `app/renderer`, React, Electron, or the native module (`contracts-purity`, issue #216) — so this move cannot relocate the original problem back through the database. `app/core/types.ts` keeps export-only re-exports of the family for existing `@core/types` importers, per the #153 facade convention; #155 is the exit condition that removes them. Record this decision here rather than relitigating it at the next split.
- Core policy owns the contract: `validateProjectBackup` in `packages/protocol/src/project-backup-validation.ts` (re-exported through `deck-bundles.ts`, with the column specs in `project-backup-specs.ts` and the legacy v1 path in `project-backup-legacy.ts`) (with `ProjectBackupValidationError`) rejects legacy and future format versions, unsupported schema versions, wrong format strings, envelope drift, missing or extra tables/columns, malformed types/enums/flags, invalid tag colors, and slide rows that break the single-owner invariant. Column lists are enumerated via `PROJECT_BACKUP_COLUMN_SPECS`; cross-table referential integrity is checked before restore.
- The repository produces and validates without mutating the active database: `exportProjectBackup()` refuses a `user_version` other than `LATEST_SCHEMA_VERSION` and gates every produced document through `validateProjectBackup` before returning; `validateProjectBackup(backup)` on `CastRepository`.
- Archives are written/read by `writeProjectBackupArchive`/`readProjectBackupArchive` in `apps/cast/main/deck-bundle-archive.ts` (single `backup.json` zip entry, shared zip helpers with the deck-bundle archive); both write and read validate the document through core policy, and the single-entry zip reader verifies archive bounds, entry counts, offsets, lengths, central/local name agreement, and CRC/size agreement (local and central headers must agree with each other and with the extracted payload) before the document is parsed.

## Deck Bundle Manifest (file format, issue #154, `.cst` extension)

- The deck-bundle manifest — `BundleManifest` (format `'cast-deck-bundle'`, `version: 2`) and its `BundleTheme`/`BundleSlide`/`BundleTalkScriptBlock`/`BundleItem`/`BundleMediaReference`/`BundleStage`/`BundleOverlay`/`BundlePlaylistItemEntry`/`BundlePlaylistSeparator`/`BundlePlaylistRow`/`BundlePlaylist` family — lives in `packages/protocol/src/deck-bundle-manifest.ts`, is decoded by `decodeBundleManifest` in `packages/protocol/src/codecs.ts`, and is read/written by `apps/cast/main/deck-bundle-archive.ts`. The `Bundle*` rename (from `DeckBundle*`) is issue #219 decision D8's vocabulary rule; the module's filename and the `.cst` file extension were kept unchanged.
- **Manifest version 2 (issue #219, decision D8)**: `BundleItem.type: ItemType` replaces the unified deck-item concept — there is no shared `Item` union entity, only three separate item shapes distinguished by `type`. `BundleTheme.themeType: ThemeOwnerType` replaces `kind`. `BundlePlaylist.rows` is a flat, ordered `BundlePlaylistRow[]` — `BundlePlaylistItemEntry` (`kind: 'item'`, one of `presentationId`/`lyricId`/`talkId`) interleaved with `BundlePlaylistSeparator` (`kind: 'separator'`, `label`/`colorKey`) — instead of entries nested inside groups; a separator is a row *in* the flat list, never a container *around* a subset of entries. There is no `libraryName` on `BundlePlaylist` (the library concept is gone) and `BundleInspectionPlaylist.groupCount`/`libraryName` are replaced by `separatorCount`. `getBundlePlaylistEntryReference` must only ever see a `kind: 'item'` row — callers discriminate on `kind` before parsing a reference.
- **Version 1 manifests are normalized at decode**: `decodeBundleManifest`'s `version === 1` branch runs `decodeLegacyBundleManifest` (structural v1 decode against the frozen `BundleManifestV1` shapes) followed by `normalizeBundleManifestV1` — a pure v1→v2 transform using the same canonical flattening order as the v25 migration (each group becomes a separator row carrying its name/`colorKey`, followed by its entries, renumbered 0..n; `kind: 'slides'` themes map to the presentation family, with a talk-family clone synthesized for any 'slides' theme a talk item referenced; `libraryName` is dropped). `inspectImportBundle`/`finalizeImportBundle` operate on the normalized manifest with no v1-specific logic; unknown/future manifest versions are still rejected explicitly.
- **Category decision (issue #154, parent #116): this is an application contract, not an IPC contract**, despite sitting alongside the RPC wire-payload shapes. None of its types is ever named in the RPC method signatures (`packages/protocol/src/ipc.ts`) — the manifest round-trips through a `.cst` file on disk, not through an IPC call's argument or return type. It is kept in its own module, separate from `rpc-inputs.ts`/`rpc-results.ts`, so the file-format versus wire-payload distinction is visible in the import path.
- This applies the precedent #215 set for `ProjectBackup*` above, one level down. `deck-bundles.ts` type-depends directly on the manifest family, and `BundlePlaylistItemEntry` deliberately mirrors the legacy owner-column shape (nullable `presentationId`/`lyricId`/`talkId`, see its declaration comment) so exported bundles keep a stable versioned on-disk schema — exactly the shape that reads as a persistence DTO and is not one. Record this here rather than relitigating it at the next split.
- The IPC surface moved in the same slice: RPC mutation inputs live in `packages/protocol/src/rpc-inputs.ts`, RPC results and query shapes in `packages/protocol/src/rpc-results.ts`, and the NDI plus observability surface in `packages/protocol/src/ndi-observability.ts`. `AppSnapshot` is classified as an IPC contract because its wire use forces its shape, but it is also the database layer's undo representation and the renderer's cached state; that dual role is recorded at its declaration, since changing it changes all three.
- The NDI frame transport has an explicit host-side release boundary. The
  shared-texture route returns `frameReleased` through main after native
  readback and submission. The matching input lease is released on completion
  or confirmed host exit; replacement waiting textures are released immediately.
  A release is not a downstream-receiver capacity claim.
- Observability collection is always-on and owned by the app: `App.tsx` mounts an `ObservabilityRuntime` child inside `WorkbenchProvider`; that child runs `useObservabilityRuntime()` from `apps/cast/renderer/features/observability/observability-runtime.ts`, continuously sampling renderer memory/rAF/video/audio health and polling `obsGetSystemMetrics()` for main-process CPU/memory/event-loop lag. The observability panel is now display-only. Timeline-to-log mirroring is opt-in state in the observability store rather than an unconditional console side effect.
- The `app/core/types.ts` facade described above was retired once every moved family had a real package owner (#155, folded into the #219 package split's W4). Its only two non-re-exported declarations, `PlaybackState` and `SlideBrowserMode`, were app-shell view state rather than shared domain/wire types, so they now live in `app/renderer/types/view-state.ts` instead of any package.

## Shared Scene Render Contract (issue #111)

- Editor preview (`apps/cast/renderer/features/canvas/scene-stage.tsx`) and NDI output (`apps/cast/renderer/output/ndi-gpu-view.tsx`) render through one shared, render-only contract: `scene-traversal.ts` (node visibility, frame geometry, back-to-front ordering — now `packages/composition/src/scene/scene-traversal.ts`), `scene-node-content.tsx` (per-kind Konva node content) and `scene-slide-background.tsx` (`SceneSlideBackground`, colour/gradient/image background painting and `needsOpaqueBackdrop`) — both now `packages/canvas/src/`. Both surfaces build their scene via `buildRenderScene`/`buildResolvedRenderScene` (`apps/cast/renderer/rendering/build-render-scene.ts`) and mount the shared traversal inside their own `react-konva` `Stage`/`Layer` tree; layer order is background first, then nodes back-to-front.
- `tests/apps/cast/renderer/rendering/scene-parity.test.tsx` is the structural parity test for this contract: it feeds identical fixtures through both the Konva traversal (`traverseSceneNodes`/`renderSceneNodeContent`) and the resolved-scene builder and asserts equivalent node identity, order, visibility, and geometry, including background kinds.
- `apps/cast/renderer/rendering/scene-layer.tsx`, an earlier render-only DOM component from #147 (`<div>`/`<img>`/`<video>` with inline styles), never gained a production consumer — both real surfaces render via `react-konva`, not the DOM — and was removed in #207 rather than adopted, to avoid two parallel answers to "what is the shared scene layer."
- NDI-only texture ownership, backpressure, native conversion and sender cadence remain in the main/engine/native boundary. The renderer scene publisher owns take claims through `apps/cast/renderer/utils/ndi-take-correlation.ts`; `SceneOutputStage` only renders the shared scene.

## Project Restore / Promotion (issue #146)

- `CastRepository.restoreProjectBackup(backup)` restores a validated `ProjectBackup` into a throwaway same-directory temporary database (`lumacast.sqlite.restore-<stamp>.sqlite`), validates the restored state, and only then promotes it over the active database via a recoverable file swap. It is deliberately NOT routine Undo: it is a distinct IPC channel (`cast:restoreProjectBackup`) that returns a full `AppSnapshot` plus the retained database path, never a `SnapshotPatch`.
- Validation chain before any file operation: the #145 codec (`validateProjectBackup` in core policy), then a restore-side document check, `assertProjectBackupReferences` — every FK column (including all nine slide owner columns and the three `playlist_entries` item-owner columns) plus the schema-soft reference `trigger_bindings.target_id` must name an id present in the backup. `trigger_bindings.source_id` is intentionally not checked because deleting slides legitimately leaves dangling sources. Collections were the other schema-soft reference this check used to cover (`actions.collection_id`); collections no longer exist (issue #219), so that reference and the paired `assertProjectBackupDefaultCollections` check (one default per `*_collections` bin) are both gone — there is nothing left for either to validate.
- Insertion runs in one transaction that starts by emptying every application-owned table (`clearProjectBackupTables`, child-before-parent) and then inserts the backup's rows (parent-before-child, every column explicit). The clear and the insert are one atomic unit, so a failure in either leaves the temporary database empty.
- Before promotion the temporary database must match the document's `schemaVersion` exactly, hold exactly the backup's declared row counts per table (`assertProjectBackupRowCounts` over all 21 tables), and pass `PRAGMA foreign_key_check` (`assertProjectBackupForeignKeys`).
- Promotion (`promoteRestoredDatabase`): both connections are `wal_checkpoint(TRUNCATE)`-ed and closed, the active database is renamed to a retained `lumacast.sqlite.prerecovery-<stamp>.sqlite` sibling that the app never deletes, the temporary database is renamed into place, and the repository reopens on the promoted file (migrations re-run as a no-op; seeding is skipped so the restored state is reproduced faithfully). SQLite `-wal`/`-shm` sidecars are moved alongside their main files. Any failure after the retain step rolls the swap back so the previous project stays active; if even the rollback fails, the retained file still holds the full previous project.
- Test-only failure-injection hooks (`ProjectRecoveryHooks`) cover every seam: before insert, after insert, before promotion, and after the active database is retained; production callers pass no hooks.
- Main validates large backup tables asynchronously in bounded batches and
  yields to the event loop between batches. The utility host reports the
  repository's validation, preparation, migration, insertion, verification,
  promotion, and completion phases; renderer loading status remains responsive
  while the restore runs.
- The IPC contract lives in `packages/protocol/src/ipc.ts` (`ProjectRestoreResult`, `IPC.restoreProjectBackup`), wired in `apps/cast/main/ipc.ts` and typed through the `apps/cast/main/preload.ts` bridge; recovery and export/validation share the `packages/persistence-sqlite/src/repositories/backup.ts` implementation (composed into the repository facade by `store.ts`).

## Snapshot Restore (flat tables, no bin-identity reseeding — issue #219 supersedes #208)

- Collections and libraries do not exist any more (issue #219, decisions D3/D4), so `CastRepository.restoreFromSnapshot(snapshot)` no longer needs the snapshot-authoritative collection-identity reseeding #208 built (clearing and re-seeding eight `*_collections` tables so that a restored snapshot's bin-default ids match the ids it was captured with). There are no bin defaults left to disagree.
- `restoreFromSnapshot` clears every application-owned table and re-inserts the snapshot's rows in one transaction, child-before-parent on delete and parent-before-child on insert (the same discipline `clearProjectBackupTables`/`insertProjectBackupRows` use): the three theme tables, slide tags, and `presentations`/`lyrics` are deleted after `slides` and re-inserted before it; `playlists` and `playlist_entries` are ordinary flat tables restored the same way as every other table — there is no special-cased tree-replacement machinery (the old `libraryBundles` full-replacement patch key is gone with it).
- The owner ordering discipline still matters for a different reason than collections: presentations/lyrics reference their theme table, and slides reference presentations/lyrics — undoing a "creation + apply-theme" sequence deletes slides, then owners, then themes, and re-inserts themes, then owners, then slides, so no insert ever violates a not-yet-created FK target.
- Routine patch-history undo/redo no longer uses `restoreFromSnapshot`. The hot path is `cast:applySnapshotPatch` → `CastRepository.applyPatch(patch)`: main validates only the tables present in the `SnapshotPatch`, then applies targeted deletes/upserts inside one transaction. The renderer already has the exact next `AppSnapshot`, so this IPC call returns success/failure only; it does not ship a full snapshot back.
- `applyPatch` still follows the same canonical table order as full restore (child-before-parent deletes, parent-before-child upserts), but because a partial patch can mix "child row stops referencing parent" with "parent row is deleted" or "cue row is deleted" with "automation steps are rewritten", it defers FK enforcement to commit for that transaction. A failed commit or later write rolls the whole patch back.
- Full-snapshot restore remains the right primitive for backup/recovery and for the smaller set of undo history entries that still store a whole snapshot rather than a patch. That split is structural in the IPC contract: `cast:applySnapshotPatch` is the incremental path, `cast:restoreFromSnapshot` is the whole-state fallback, and `cast:restoreProjectBackup` remains the distinct recovery channel.

## `AppSnapshot.slides` / `AppSnapshot.slideElements` scope (issue #211)

- `CastRepository.getSlides()` and `CastRepository.getSlideElements()` are both scoped to presentation- and lyric-owned slides and agree on that scope exactly. Theme, overlay, and stage container slides and their elements are never in either collection; they are surfaced through their own owner's `elements` field instead (`PresentationTheme`/`LyricTheme`/`OverlayTheme.elements`, `Overlay.elements`, `Stage.elements`, populated via `getSlideElementsBySlideId`).
- Before #211, `getSlideElements()` was unfiltered and returned every `slide_elements` row regardless of owner, so `AppSnapshot.slideElements` silently disagreed with `AppSnapshot.slides` about scope. Every real database hit this immediately (every fresh repository self-seeds a default overlay with a branding element), and the mismatch produced two defects fixed as local workarounds before the getter itself was corrected: #208 (`restoreFromSnapshot` inserting container elements into item content slides on every restore) and #209 (a rollback test whose `slideElements` count included container elements it never created, later rewritten to assert a delta from a baseline instead of an absolute count).
- `tests/packages/persistence-sqlite/src/snapshot-scope.test.ts` pins this contract directly for a repository holding items of each type, a theme, an overlay, and a stage together, so a future change to either getter fails loudly instead of resurfacing as a downstream defect.
- The incremental `SnapshotPatch` path (`buildPatch`/`getSlideElementsByIds`) never carried container elements in `upserts.slideElements` in the first place — `createTheme`/`updateTheme`/`createOverlay`/`updateOverlay`/`createStage`/`updateStage` only ever patch `upserts.presentationThemes`/`lyricThemes`/`overlayThemes`, or `upserts.overlays`/`stages`, never `upserts.slideElements`. The wide behavior was exclusively a `getSnapshot()` full-refresh artifact, which is why no renderer surface needed updating: consumers either key off item-owned slide ids (drawn from the item-scoped `slides` collection) or read a container's own embedded `elements` field, never the shared `slideElements` array, to display theme/overlay/stage content.


## Playback schedules

Independent `PlaybackSchedule` records hold either ordered slide durations or an audio asset binding with timed markers. They refer to existing item and slide IDs and participate in snapshot patches, history, and full project backups. Slide-timing order belongs to the schedule, not the content item.

`@lumacast/automation` owns the headless schedule runtime. `PlaybackSchedulesProvider` supplies the actual audio playhead and the existing slide activation boundary. Audio bindings take priority over timers; manual output changes suspend audio sync until Resume. Marker seeks activate only the destination and retain existing slide triggers. See ADR-0024.

## Overlay reuse

The theme UI offers presentation and lyric families. Overlay designs are reused through overlay duplication. Legacy overlay-theme data remains readable for backup compatibility; existing overlays already own their copied elements and background and require no appearance migration. See ADR-0025.


## Scoped media drops and bundle imports

Bundle import uses the existing Choose bundle picker, inspection, broken-reference decisions, and confirmation workflow. There is no app-wide bundle drop overlay or import handler. Media file drops remain scoped to the media bin. The shell only prevents dropped-file navigation, without importing or inspecting the file (ADR-0027).

### Audio waveform, video filmstrip, and media volume

Authored Program video decoders survive consecutive takes with the same
original source and visible occurrence. Canvas nodes borrow the live decoder
from the playback owner. The offscreen Audience renderer owns its session.
See ADR-0143 for identity, audio and lifetime rules.

The audio transport uses a compact waveform with on-track marker popovers and a fixed-width binding selector (ADR-0028). `use-audio-waveform.ts` decodes audio with an `OfflineAudioContext` for analysis only and keeps a bounded source-keyed job/cache outside the tab component lifecycle; the existing media element remains the playback clock. Hiding the tab unsubscribes its UI without aborting analysis or reconfiguring the live playback and NDI audio device. Renderer fetches may use the capability-checked `cast-media:` scheme. Failed analysis leaves scrubbing and playback available.

The video transport uses the same compact strip shape as a filmstrip scrubber. `use-video-filmstrip.ts` samples twelve frames through a detached muted video element and canvas, keeping a bounded source-keyed extraction job/cache outside the tab component lifecycle. Navigation unsubscribes the visible strip without destroying an in-flight decoder for the armed source. It never seeks the live layer-video element, and preview failure leaves the ordinary video transport usable.

Audio and layer-video volume are independent session controls applied to their media elements, shared by local playback and NDI capture. Muting preserves the chosen level. The Program's retained authored-video element also feeds that Web Audio capture mix; its per-element speaker-monitor gain follows Program visibility while the Audience PCM route keeps running. The offscreen Audience video clone remains muted and isolated. NDI scene snapshots carry sparse, source-and-occurrence keyed Program clock samples so a fresh clone can seed at the extrapolated Program time before first play; if the first sample arrives after natural autoplay starts, it can correct that element once. The headless projection and seek policy lives in `@lumacast/playback`; Cast retains source identity, decoder lifetime, and DOM media ownership. Ordinary takes do not seek an already-seeded clone, and sparse samples do not provide continuous A/V lock. Without a loaded Program sample, Audience follows authored autoplay and may remain offset. The kernel ID primitive uses ambient Web Crypto rather than importing a Node builtin into renderer consumers.

## Stream mode (ADR-0146)

Stream mode renders LumaStream's studio inside Cast. `apps/cast/main/stream/`
holds the host wiring, and the studio itself is `@lumacast/stream-studio` and
`@lumacast/stream-host`, described in [stream.md](stream.md).

- **Start.** Launch creates nothing. The first visit to Stream, or to a Stream
  settings page, calls `cast:stream:start`; the host then registers its IPC,
  media protocol, and helpers and runs until quit. A stored `stream` mode opens
  as Show.
- **Lifetime.** The studio provider mounts beside the screen router once and
  stays mounted, so a live channel keeps running in every mode. Cast's own
  Audience and Stage outputs treat Stream like Show: they are never frozen.
- **Data.** Everything Stream stores is under `<userData>/stream`. Cast's
  database, snapshots, and project backup do not include it.
- **Permissions.** Camera, microphone, and screen capture are denied until the
  host has started, and then follow the host's source-scoped rules.
- **Quit.** `QuitGate` confirms live channels, flushes settings and the project,
  and awaits recording tails and replay saves before Cast tears down outputs.
  Cancelling the initial confirmation leaves live outputs running. The window
  close and reload paths use the same flush (ADR-0150).
- **Window size.** The workbench is at least 830 px wide, the sum of Stream's
  panel minimums.
- **NDI.** Stream has one sender in its own utility process. Its owner can
  stop it. Other routes wait until it is free. After renderer recovery, Show
  and Stream NDI stay off until the operator enables them (ADR-0147).

## Output channels (ADR-0147)

`renderer/contexts/output-channels/` holds the channel model, its stored
settings, and which channels are on. `renderer/features/outputs/` holds the
settings page, the first output's toolbar button and the toolbar panel (a card on the page and
a row in the panel are the same parts, from `output-channel-parts.tsx` and
`output-menu.tsx`; the shell passes them to `AppToolbar`), and
`features/playback/` the routes that run in the workbench:

| Route | Where it runs |
| --- | --- |
| Show to NDI | The offscreen output windows and native senders described under NDI Telemetry, one per `NDI_OUTPUT_NAMES` entry |
| Show to a display or to Stream | `show-feed.tsx` draws a captured `SceneOutputStage` |
| Stream to a display or NDI | `renderer/application/stream/stream-outputs.tsx` |

`main/output-displays.ts` lists displays and places output windows. The renderer
can only name a display in the window's name (`parseOutputWindowName`); it cannot
position a window. Turning on a channel fed by Stream starts the Stream host.
The toolbar, its panel and the menu toggle channels through `useOutputChannelActions`. The
assistant, which runs outside React's render, tries `setWindowOutputEnabled`
first and falls back to main's NDI sender when that returns false.
