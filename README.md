# LumaCast suite

A suite of seven cross-platform Electron desktop apps for presentation, photo, lyric-video, audio, live-production, and file processing, built on shared headless packages.

The repository is an npm workspace of seven apps and their shared packages. Each app links to its architecture notes:

- `apps/cast` — LumaCast, the NDI presentation app ([architecture](docs/architecture/cast.md))
- `apps/cloud` — LumaCloud, the suite manager: installs, updates, downgrades, and removes the other apps ([architecture](docs/architecture/cloud.md))
- `apps/flux` — Lumaflux, the photo editor ([architecture](docs/architecture/flux.md))
- `apps/chord` — LumaChord, the lyric-video maker: audio plus timed lyric cues rendered and exported as video ([architecture](docs/architecture/chord.md))
- `apps/soundboard` — LumaSoundboard, a standalone desktop app with named boards, audio import, and per-sound play, pause, stop, and removal ([architecture](docs/architecture/soundboard.md))
- `apps/stream` — LumaStream, a Windows-first live production app with scenes, capture sources, imported media, audio mixing, configurable WebM/MP4/Matroska recording, and RTMP/RTMPS/SRT/RIST/NDI output ([architecture](docs/architecture/stream.md))
- `apps/recast` — Recast, a local batch file converter, editor, compressor, and archive tool ([usage](apps/recast/README.md), [architecture](docs/architecture/recast.md))

The suite glossary is [CONTEXT.md](CONTEXT.md); decisions are indexed in [docs/adr/](docs/adr/README.md).

## Getting started

1. Use the pinned toolchain: `nvm use` (Node from `.nvmrc`).
2. Install: `npx --yes npm@11.21.2 install`.
3. Run an app: `npm run dev:cast` (or `dev:cloud`, `dev:flux`, `dev:chord`, `dev:soundboard`, `dev:stream`, `dev:recast`).
4. Test: `npm test` runs the whole Vitest suite; for one app, `npx vitest run tests/apps/<app>`. `npm run test:coverage` runs the whole suite under v8 coverage, prints a per-area table, and fails below the thresholds in `vitest.config.ts` (reports in `coverage/`, open `coverage/index.html`).
5. Lint: `npm run lint` (ESLint, zero warnings; `npm run lint:fix` applies safe fixes).
6. Run CI locally before pushing: `npm run ci -- --app <app>` for one app, or `npm run ci:affected` for exactly what the gate would run for your diff.

Each app is self-contained: it ships its own main process, renderer, and
`package.json` (which owns its release version), and it shares only the
headless packages under `packages/`. No app imports another, and no package
imports an app; `tool/check_electron_architecture.mjs` enforces both.

## Stack

- Electron + TypeScript
- React
- React-Konva
- SQLite via `node:sqlite`
- Native NDI bridge in `packages/ndi-native`

## Requirements

- macOS 13 (Ventura) or newer for macOS builds of all seven apps
- Windows 10 or newer on 64-bit systems; Linux requires a 64-bit distribution
  supported by both Chromium and its vendor. See [Electron's platform policy](https://github.com/electron/electron/blob/v44.10.2/README.md#platform-support).
- Node.js `22.23.4` for development and CI (`.nvmrc`); API compatibility starts at `22.18.0`
- npm `11.21.2` (`package.json#packageManager`)

All seven apps pin Electron `44.10.2`. Keep their runtime pins and the lockfile
in sync; development, smoke tests, and packaged apps use that same baseline.

For the native NDI addon build, also install the toolchain for your
platform. CI compiles and packages the addon on Windows, macOS, and Linux;
the transport tests use a mock NDI runtime. Installed applications still
need the platform NDI runtime described below.

- **Windows**: Visual Studio Build Tools with the C++
  workload, Python `3.12` or newer, and an NDI Runtime/Tools install
  providing `Processing.NDI.Lib.x64.dll`.
- **macOS**: Xcode Command Line Tools, and an NDI SDK/
  runtime install providing `libndi.dylib`.
- **Linux**: a C++17 toolchain, and an NDI SDK/runtime
  install providing `libndi.so`.

## Install

`package-lock.json` at the repository root is the only lockfile. The root
package is the workspace root; `apps/*` and `packages/*` are its members.

For local development:

```bash
npx --yes npm@11.21.2 install
```

For CI or any clean reproducible install:

```bash
npx --yes npm@11.21.2 ci
```

Development launchers prepare the app's pinned Electron binary on first use.
These install commands select the declared npm without changing a global installation.
CI selects and verifies that npm version before installing dependencies.
Install scripts apply Chord's hash-checked MediaBunny lifecycle patch. If scripts
were intentionally skipped, run `npm run postinstall` before Chord dev/build;
those commands verify the patch and its ESM path. See
[ADR-0123](docs/adr/0123-chord-mediabunny-lifecycle-patch.md).

## Run

Start an app in development:

```bash
npm run dev:cast
npm run dev:cloud
npm run dev:flux
npm run dev:chord
npm run dev:soundboard
npm run dev:stream
npm run dev:recast
```

`npm run dev` is an alias for `npm run dev:cast`.

Cast, Stream, and Flux keep their Figma icon sources in each app's
`resources/icon.svg`. After replacing a source, run `node tool/generate-app-icons.mjs`
to regenerate PNG, ICO, ICNS, and favicons. Mac icons use an 824-pixel image
centered on a transparent 1024-pixel canvas; the runtime Dock PNG and packaged
ICNS share this padding. Windows, Linux, and favicons use the full design frame.

For a read-only Cast browser preview, run `npm run build:cast` followed by
`npm run preview:browser`, then open the printed `127.0.0.1` URL. The preview
uses a temporary copy of Cast's database and serves only on loopback. Use
`npm run preview:browser -- --db /path/to/lumacast.sqlite --user-data-dir /path/to/user-data`
to choose an explicit database and media directory.

LumaSoundboard saves named boards and imported audio copies in its own local
user-data directory. Playbacks may overlap within a board. Pause preserves the
position; Stop returns to the selected start; switching boards stops the previous
board. Each sound has a seekable playhead, saved start/end timestamps, a loop
toggle, and an optional shortcut. Timestamp fields accept seconds,
`mm:ss.sss`, or `hh:mm:ss.sss`; an empty End uses the audio duration. Loop repeats
the selected range or the full audio by default. Shortcuts toggle playback on
the active board only while this app has focus and no field is being edited.
Supported imports are MP3, WAV, OGG, FLAC, M4A, AAC, and Opus; playback reports files the
desktop decoder cannot read.

LumaStream stores its scene collection and imported images, video, and audio in
its own local data directory. It currently supports display/window capture,
selectable camera and microphone devices, still images and timed image
slideshows with ordered slides, adjustable duration and looping, scene transitions, source positioning
and visibility with exact transform and aspect-preserving fit controls, audio
balance and monitoring/mixing, per-capture cursor behavior, custom canvas sizes
and fractional frame rates, WebM, MP4, or Matroska recording with
configurable bitrates, RTMP/RTMPS streaming with configurable audio and video
bitrates and a selectable audio track, six-track source routing and multitrack
recording, a 5–60 second replay buffer, HTTP(S) browser sources, and multiple
  named scene collections that can be created, duplicated, renamed, switched,
  and deleted, with portable collection bundles that include referenced media,
  plus independent output profiles for shared video, recording, streaming, and
  hotkey settings that can be imported and exported.
Scene editing includes bounded undo/redo, source copy/paste, delete, and the
common fit, stretch, center, and reset transform shortcuts.
Scene thumbnails show the composed scene and a vertical input-activity meter.
In Studio Mode, source and Mixer edits stay in Preview until Transition commits
them to Program, including edits to the same scene already on air. Captures stay
live, while Preview-only video, audio, and slideshow timers wait for Program.
The left side of the monitor toolbar shows playback controls for visible audio
and video sources in Preview or Program. Select a source to play, pause, restart,
or stop it in Program.
Matching video, audio, slideshow, presentation, and browser resources share one
session across scenes and keep their state when transitioning away and back.
**Reset when entering Program** is off by default and never resets a resource
that remains on air through a transition.
Disconnected cameras show color bars; unavailable assets and inputs have source
indicators, and action notices appear at the bottom right.
The app is Windows-first and is built independently from OBS. Per-source crop,
color correction, opacity, blur, chroma key, audio monitoring, microphone noise
suppression, gain, noise gate, expander, compressor, and limiter controls are available.
Right-click a source and choose **Properties**, or double-click its row, to open
its settings in a dialog without resizing the Sources dock. Source availability
uses status icons; hover an icon for the status and any error details.
Image Slideshow accepts multiple images at once, and **Add Images** in its
properties appends more (up to 100). **Presentation** imports `.pptx` and `.pdf`
files as static slides; export Google Slides to either format first. Imports
stay local and support files up to 50 MB and 100 slides. PowerPoint formatting
may differ; use PDF to preserve the authored appearance. Animations and embedded
media are not played.

**Previous**, **Next**, and **Reset** at the right of the transition bar change
the selected slideshow or presentation in Preview and Program together. The
slide picker keeps its selection while preparing other scenes, including a
deck that remains live on Program. Studio Mode and the Program projector are
beside Settings in the top bar. Slideshows stay manual unless **Advance
automatically** is enabled in Properties; manual navigation pauses it again.
Other source property edits remain staged in Studio Mode until **Transition**.
Hidden sources stay in the Sources list but leave playback controls and audio
panels. When every visible copy is hidden, Stream releases its runtime resources;
slide positions and seekable media playback state are retained. Browser pages close and reload
when shown again. A still-visible Program copy remains live until Transition.
Select a browser source and choose **Interact** above Preview to click, type,
and scroll in the page; press Escape to return to canvas editing.
Canvas dragging snaps to canvas and source edges or centers; hold Alt to bypass.
Hold Shift while resizing to preserve aspect ratio, or Command on macOS / Ctrl
on Windows and Linux while dragging a handle to crop. Fit, center, and reset use
Command/Ctrl+F, Command/Ctrl+D, and Command/Ctrl+R.
Global hotkeys can toggle streaming controls, recording, and replay capture.
Browser sources can route page audio through the per-source mixer.
On Windows and macOS, display sources can include explicitly selected application
audio or the system mix. **Capture audio** and **Audio source** control that choice.
Window Capture stays video-only: the current native audio APIs capture an app or
process tree, including its other windows. Stream disables window audio rather
than capturing a broader mix. Use a Browser source to isolate one page's audio.
Application Audio Capture lists apps with visible, non-minimized windows and audio
session evidence; it captures the selected app, including its other windows.
Capture-picker previews retain a 16:9 frame and fit the thumbnail without cropping.
Video devices have a
**Capture audio** toggle and a separate audio-input selector; Stream selects an
input automatically only when the device reports one unambiguous matching input.
If audio cannot start, video stays available and the source reports the audio
problem. Existing camera sources remain video-only until audio is enabled.

NDI sources are available from **Add source > NDI Source**. Refresh the source
list, choose a sender, and use its source properties to toggle audio or reconnect.
**Controls > NDI output** broadcasts the current Program canvas and a selected
mixer track independently of RTMP streaming and recording. Output is stereo and
scales to fit 1920 × 1080 at up to 60 FPS; input supports BGRA video up to
3840 × 2160 pixels.
NDI sessions stop when Stream closes and must be started again explicitly.
Live composition and capture continue while Stream is covered or minimized.
Install the NDI Runtime on each machine using NDI. Development requires
`npm run build:ndi-native`; the platform addon must also be built before packaging
Stream. The runtime is loaded only when NDI is used, so missing NDI support does
not prevent other Stream features from running. See the
[native bridge setup](packages/ndi-native/README.md).
After building Stream, `npm run test:ui --workspace apps/stream` exercises the
camera sound controls with generated devices in an isolated scene collection.
Set `NDI_LOCAL_LOOPBACK_TEST=1` to also run the NDI input/output smoke test with
a generated pattern and tone. NDI tests require the built addon and local runtime;
they publish only synthetic test media.
The macOS `node tests/apps/stream/e2e/audio-pitch.smoke.mjs` probe verifies the
native helper through a local RTMP recording with owned synthetic tones.
`node tests/apps/stream/e2e/browser-audio-isolation.smoke.mjs` verifies that two
Stream-owned pages do not mix their audio. Both require a Stream build and use
isolated profiles; neither captures user audio nor starts an external broadcast.
YouTube account connection uses a Google OAuth Desktop app client ID supplied
as `LUMASTREAM_GOOGLE_CLIENT_ID` when building LumaStream. Connected accounts
can select or create upcoming streams and stream to YouTube over RTMPS; OAuth
tokens are stored with the operating system's secure credential storage. The
YouTube dock lists scheduled streams with thumbnails and shows viewer counts,
input health, and provider notices. Account and manual streaming controls are in its
Settings dialog; new streams are created in a separate dialog. The dock shows
local output state separately from YouTube's reported stream health. Viewer
counts require a connected account and a selected broadcast; a manual stream
key alone cannot supply them. Missing counts remain unavailable rather than zero.
YouTube's Data
API does not expose the general Content ID warning feed.
The Zoom Meeting SDK uses a Public Client ID supplied as
`LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID` when building LumaStream. Connected Zoom
accounts can select or create scheduled meetings; OAuth tokens are stored with
the operating system's secure credential storage. The Zoom panel keeps the
selected meeting, connection stage, and elapsed output time in view; account
settings and meeting creation open in separate dialogs. Participant counts are
not currently collected by the SDK bridge. The native Meeting SDK sender
joins with the connected user's ZAK and sends raw I420 video and PCM audio from
the program canvas and mixer through Production Studio. It runs alongside
YouTube RTMPS and local recording. Zoom's CPU pixel conversion can limit frame
rate at 4K. The SDK app key, OAuth access token, and
user's ZAK serve separate purposes. Production Studio can send only when the
signed-in user is the meeting host or co-host. Zoom requires app review before
joining meetings outside the SDK app owner's account.
The Controls panel contains streaming, recording, and replay actions, with
independent stop or cancel controls for each active destination. Select a YouTube
stream and/or Zoom meeting in its dock, then use **Controls > Start Streaming**
to start the selected destinations together. **Return** clears a selection before
starting; destination changes stay locked while any output is connecting or live.
Refresh retrieves
the provider's latest schedule, including entries created elsewhere. With no
provider selected, Start Streaming opens the manual destination dialog. Global
settings are available from the title bar. File > Convert to MP4 and Settings >
Advanced repackage MKV or WebM recordings without re-encoding, keeping the
original file.
Zoom's PKCE guide lists Meeting SDK 7.0.2 as preferred. Use the exact native
Windows/macOS packages and version supplied through the Zoom Marketplace, then
check their platform changelog and minimum-version policy before packaging.
Windows builds require Visual Studio 2019 or later; macOS 7.x builds require
Xcode 26 or later. Zoom's macOS SDK does not support the App Sandbox.
Set `ZOOM_MEETING_SDK_ROOT` to the extracted platform package's `x64` directory
on Windows or its `ZoomSDK` directory on macOS. `npm run prepare:zoom-native
--workspace apps/stream` builds the Electron Node-API addon and stages the vendor
runtime for packaging; the pack and distribution commands run it automatically.
The SDK archive and generated runtime remain outside source control, and the
Zoom license notices are copied into the app's third-party notices.
Configure the Zoom OAuth app with public PKCE enabled, the loopback redirect
`http://127.0.0.1/oauth2callback`, and the `meeting:read:list_meetings`,
`meeting:write:meeting`, `user:read:user`, and `user:read:zak` scopes. Zoom's
OAuth guide documents refresh-token requests with Basic client authentication
using the client ID and secret, but does not document a secretless refresh flow
for public clients. For local development, set `LUMASTREAM_ZOOM_CLIENT_ID` and
`LUMASTREAM_ZOOM_CLIENT_SECRET` in ignored `.env.local`; the development launcher
uses the confidential client for token exchange and refresh. These credentials
are never inserted into application bundles. Packaged builds use the public
client flow and will ask users to reconnect after the access token expires
(normally after one hour). A production rollout that preserves one-time
connection needs a hosted refresh service. Disconnecting removes this device's
encrypted credentials.
See [Zoom's public-client PKCE guidance](https://developers.zoom.us/blog/public-pkce/),
[Meeting SDK authorization](https://developers.zoom.us/docs/meeting-sdk/auth/),
the [Windows SDK requirements](https://developers.zoom.us/docs/meeting-sdk/windows/start-join-mtg-webinar/pkce/)
and [macOS SDK requirements](https://developers.zoom.us/docs/meeting-sdk/macos/get-started/),
and the [Windows](https://developers.zoom.us/docs/meeting-sdk/windows/default-ui/advanced-features/production-studio-mode/)
and [macOS](https://developers.zoom.us/docs/meeting-sdk/macos/custom-ui/advanced-features/production-studio-mode/)
Production Studio guides.
Multiview monitors the live program and scene previews while keeping program
audio and the full-resolution output canvas on the live scene.
The program canvas remains stable across monitor layouts and can open in a
separate aspect-contained projector window.
Streaming and MP4 output can use Media Foundation, NVIDIA NVENC, Intel Quick
Sync, AMD AMF, or software OpenH264 with supported rate-control settings.
Dedicated game capture, plugins, and full filter-catalog parity are outside
Stream's current scope. Virtual camera is deferred; other advanced output controls
remain outside the current implementation. The bundled
FFmpeg runtime is LGPL-licensed. Its notice and provenance are packaged; this private checkout
does not yet include the complete corresponding source package required before
distributing a binary.

Package a Windows soundboard installer with
`npm run dist:win --workspace apps/soundboard`. Output is in
`apps/soundboard/dist/`.

Build production assets:

```bash
npm run build           # all seven apps
npm run build:cast
npm run build:cloud
npm run build:flux
npm run build:chord
npm run build:soundboard
npm run build:stream
npm run build:recast
```

Package the Windows Stream installer with `npm run dist:stream:win`. Output is
in `apps/stream/dist/`.

Preview the built renderer bundle:

```bash
npm run preview
```

## Testing

Run unit tests:

```bash
npm test
```

Run Cast's end-to-end tests (Playwright against the built renderer; see `playwright.config.ts`):

```bash
npm run test:e2e
```

For Flux's real desktop interaction suite, including an isolated 1,000-photo library:

```bash
npm run build:flux
npm run e2e --workspace apps/flux
```

It creates temporary photos and catalogs, preserves source files, and writes screenshots and timing results to `apps/flux/output/playwright/`. Use the workspace Node version from `.nvmrc`. CI runs it for Flux through `npm run ci -- --app flux --e2e` (under `xvfb-run` on Linux). Cast, Flux, Stream and Chord have end-to-end suites (Stream and Chord expose `e2e:ci`); every app also gets a launch smoke (`node tool/ci/launch-smoke.mjs --app <app>` after `npm run build:<app>`) that starts the built app and checks it paints without a crash.

Check the architecture rules against the working tree:

```bash
npm run check:architecture
```

Run the architecture rule fixtures:

```bash
npm run test:architecture
```

Every ADR states its status (`Status: Accepted`, or a `## Status` section; also Superseded, Proposed, Rejected, Deprecated, Draft, Implemented). After adding or editing an ADR, regenerate the index, which groups records by app (CI fails when it is stale or a record has no status):

```bash
npm run adr:index
```

`npm run test:e2e` now bootstraps itself from a fresh shell:

- builds the app
- installs the Playwright Chromium browser if needed
- starts the preview server automatically
- writes Playwright artifacts to `test-results/`

## Native NDI addon

Build the addon explicitly when you need the real NDI path:

```bash
npm run build:ndi-native
```

Clean or rebuild it:

```bash
npm run clean:ndi-native
npm run rebuild:ndi-native
```

If the addon is missing or the runtime library cannot be found, the app falls back to a no-op sender and logs a warning.

## CI and releases

- One entry point, [.github/workflows/ci.yml](.github/workflows/ci.yml), runs on every pull request and push to `main`. Its `detect` job also checks the ADR index and warns when the tracked prebuilt NDI addon is older than its native sources, and works out which apps the change affects ([tool/ci/affected-apps.mjs](tool/ci/affected-apps.mjs): the app's own tree, any package it imports directly or transitively, or shared tooling). Cast, Cloud, Flux, and Chord call [.github/workflows/ci-release.yml](.github/workflows/ci-release.yml); Stream and Soundboard call the read-only [.github/workflows/ci-validate.yml](.github/workflows/ci-validate.yml), which also supplies validation for the release pipeline. Besides the full Linux validation (which also runs each app's `e2e:ci` script under xvfb when it has one), each selected app's typecheck, unit tests, build, and launch smoke also run on macOS and Windows, so platform-gated tests do not silently skip and platform build or startup failures surface before release. A documentation-only change runs no app pipeline. A manual run takes an `apps` input: `all`, `affected`, or a list such as `cast,flux`.
- CI is reproducible locally. `npm run ci -- --app cast` runs exactly the validation steps CI runs for Cast (add `--e2e` for the launch smoke and end-to-end suites); `npm run ci:affected` runs the apps the gate would select for your diff against `origin/main`; `npm run ci:apps -- --base origin/main` only prints the selection. Use the Node version in `.nvmrc` (`nvm use`) to match CI. Only packaging and the macOS/Windows legs need the hosted runners.
- Releases are stable only; there is no prerelease workflow.
- Release signing is warning-only by owner decision: when Apple or Windows signing secrets are absent the build is unsigned, CI warns, and the release notes flag the unsigned platforms.
- A push to `main` releases an app only when that app's own `package.json` version (`apps/<app>/package.json`) is a stable semantic version **strictly greater** than its baseline. A missing baseline or unchanged version ends after validation; Cast can fall back to the previous root manifest during migration. A manual dispatch validates by default; checking `release` on `main` may publish an unpublished eligible version without a baseline increase, provided it exceeds the highest published version.
- The version release is immutable, tagged `<app>-v<version>`, and carries the installers. A permanent `<app>-feed` release carries generic updater metadata only: its installer URLs are absolute and point at the immutable `<app>-v<version>` release that produced them.
- All four release apps ship `provider: generic` against their own `<app>-feed` release. Only legacy shipped Cast versions read the repository's "latest release" slot (`provider: github`); that slot is still taken only by a Cast version release (`make_latest=true`), and no other app or feed release ever takes it.
- Cast keeps its identity through the move: product name `LumaCast`, app id `com.lumacast.app`, current version `0.2.0`.
- Release note grouping is configured in [.github/release.yml](.github/release.yml).

See [docs/ai-agent-commits.md](docs/ai-agent-commits.md) for commit and release conventions, and [docs/release-setup.md](docs/release-setup.md) for signing, packaging, and platform-support detail.

## Multiple selection

The suite shares selection behavior through [`@lumacast/selection`](packages/selection/README.md): Ctrl/Cmd-click toggles entries, Shift-click selects list ranges, and selection stays separate from playback or the active editor item. Select several entries and use one bulk action or Delete where supported. Canvas and timeline movement preserves the selected items' offsets; reorderable lists preserve their relative order. Each app keeps its own permissions, confirmations, undo, and lock rules.

In Chord, Tab enters the lyric track; Left/Right and Home/End focus cues. Space selects, Shift+Space extends the selection, and Ctrl/Cmd+Space toggles a cue. Enter selects the cue and focuses its text editor when the inspector is open. Outside controls, Space plays or pauses.

Flux's **Remove from library** preserves original files. Soundboard removal deletes managed audio copies. Cloud's selected-app actions require explicit management actions and retain its per-app grants; selecting cards never downloads or installs anything.

In Flux, opening Export fixes the batch to the photos selected at that moment. Later selection changes do not change that batch. Failed editor previews offer **Retry preview**; edits and export copies preserve the original files.

Photo selection, ratings, batch adjustments, and exports support up to 10,000 photos per operation. Rating and adjustment batches validate every target before saving; a missing target leaves the entire batch unchanged. Successful imports clear search and rating filters so the new photos are visible.

## Updater status

LumaCloud owns update checks and notifications. Cast has no runtime updater or update-check menu. Cloud remains available in the system tray after its window closes and checks for newer installed-app versions every six hours when **Check for updates in background** is enabled. Notifications open Cloud; downloading and installing require an explicit action. **Check for updates on launch** independently controls the startup catalog check. Cloud's own updater uses `cloud-feed` with automatic downloading and installation disabled. It also installs, updates, downgrades, and removes managed apps after a per-app permission grant (see [ADR-0116](docs/adr/0116-cloud-update-supervision.md)). Existing app-isolated release feeds remain available for release metadata and older shipped clients.

## Architecture

- `apps/cast/main/`: Electron main process, IPC, and NDI integration
- `apps/cast/renderer/`: React workbench and editor surfaces
- `packages/kernel/`: dependency-free primitives shared by every package
- `packages/composition/`: the visual-document domain model and headless scene contract
- `packages/automation/`: the cue/automation/trigger model and deterministic runtime
- `packages/commands/`: shortcut and app-menu command vocabulary
- `packages/protocol/`: the versioned IPC surface, codecs, and snapshot patches
- `packages/persistence-sqlite/`: SQLite schema, migrations, and the `CastRepository` store
- `packages/engine/`: the NDI output-engine runtime and diagnostics
- `packages/playback/`: headless playback decisions
- `packages/canvas/`: the Konva render/editing layer
- `packages/selection/`: shared selection transitions, React hooks, group ordering, and bulk-action helpers used across the suite
- `packages/ui/`: shared, domain-agnostic React UI primitives and the Tailwind theme (`@lumacast/ui/theme.css`)
- `packages/suite/`: the renderer-safe LumaCast suite model (app registry, version rules, release-catalog and updater-metadata parsing, app-state derivation) that LumaCloud renders
- `packages/markers/`: timed lyric cues (CSV/LRC/SRT parsing and formatting, timestamp helpers, format detection) shared by LumaCast's audio-sync markers and LumaChord's lyric-video import/export
- `packages/ndi-native/`: native Node-API bridge for NDI

`packages/canvas` and `packages/ui` are the only packages that may use React and
React DOM for presentation; only `packages/canvas` may additionally use Konva and
React-Konva (Electron stays banned for both). `packages/ui` depends only on
`packages/kernel`, so a shared control can never couple itself to a domain model
or to one app.

Cast is the visual reference for the suite. Stream uses the same semantic colors,
typography, buttons, and menus from `@lumacast/ui`; its styles define production
layout without a separate palette or text scale.

See [AGENTS.md](AGENTS.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (with the per-app notes and package charters in [docs/architecture/](docs/architecture/workspace.md)) for the full layering rules, and [docs/adr/0043-root-apps-and-per-app-release-pipeline.md](docs/adr/0043-root-apps-and-per-app-release-pipeline.md) for the app layout and release pipeline decisions, and [docs/adr/0044-lumacloud-suite-manager.md](docs/adr/0044-lumacloud-suite-manager.md) for the LumaCloud suite manager.

## Notes

- `node:sqlite` still emits an experimental/release-candidate warning on current Node 22+ lines. That warning is expected.
- The persistence database is stored in the Electron user data path as `lumacast.sqlite`. Older installs with a `recast.sqlite` file are renamed automatically on first launch.
