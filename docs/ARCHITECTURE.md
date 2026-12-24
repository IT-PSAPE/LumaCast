# Architecture

The npm workspace contains seven Electron apps and shared packages. Each app owns
its main process, preload and renderer. Packages cannot import app code, and apps
cannot import one another.

## Apps

| App | Responsibility |
| --- | --- |
| `apps/cast` | Presentation editing, live playback, NDI outputs and automation |
| `apps/cloud` | Suite installation, updates, version selection and removal |
| `apps/flux` | Non-destructive photo catalog and editing |
| `apps/chord` | Timed lyrics and audio rendered to video |
| `apps/soundboard` | Boards of independently played audio clips |
| `apps/stream` | Live scenes, capture, mixing, recording and streaming |
| `apps/recast` | Local file conversion, compression and editing |

## Shared packages

| Packages | Responsibility |
| --- | --- |
| `kernel`, `desktop` | Shared primitives and secure Electron main-process helpers |
| `composition`, `canvas` | Visual document and scene model, Konva rendering and editing |
| `commands`, `automation`, `playback` | Command registry, automation runtime and playback decisions |
| `protocol`, `persistence-sqlite` | Cast IPC and validation contracts, SQLite storage and migrations |
| `engine`, `ndi-native` | NDI service and native bridge |
| `photo-imaging` | Photo processing and RAW workers |
| `stream-model`, `stream-host`, `stream-studio` | Stream contracts, main-process services and renderer |
| `ui`, `selection`, `markers` | Shared controls, selection behavior and timed-cue formats |
| `photo-model`, `photo-library`, `suite` | Photo data and catalog, managed-app registry and release models |

## Process boundaries

Main owns filesystem access, persistence, native modules and OS permissions.
Preload exposes a typed IPC bridge. Renderers use that bridge and validate
untrusted input at the receiving boundary. Keep Node and Electron imports out of
renderer-safe packages.

Within a renderer, screens and application modules compose features through
their public `index.ts` entries. Features do not import one another. Shared
renderer utilities and contexts sit below the composition layer.

Cast sends opaque media references to the renderer. The main process grants
local paths through file selection and drops. When it copies legacy media
into the library, the persistence host resolves old drafts in database write
order. The renderer updates matching references in the open project and its
undo history. New image and video elements retain the selected media asset ID,
so replacements follow that asset when multiple assets share a source. Legacy
elements without an ID continue to follow source matching. Reclaiming unused
files takes exclusive access during the reference scan and deletion.

Cast and Stream keep separate local profiles. Recording tracks carry a
profile and process identity until the writer releases them. See
[recording recovery](../apps/stream/README.md#recording-recovery).

## YouTube sign-in

Cast uses a system browser, loopback callback and PKCE. The current Google
desktop client also requires a secret. Shipping it in an installer would
expose it to every installation. A [separate token service](../tool/youtube-sign-in/api/token.ts)
supplies it for code exchange and refresh. The service receives sensitive
grants in transit and has no token store. Its HTTPS destination is fixed at
build time. A machine with a runtime credential goes directly to Google.

Channel lookup, broadcasts and revocation stay between the Electron main
process and Google. The browser reports success after channel lookup and
encrypted token storage. See [release setup](release-setup.md#youtube-sign-in).

## Video delivery

Show display windows copy completed Konva paints. A Show feed routed
into Stream captures new paints and refreshes still images once a second
for late subscribers. Stream Program and Preview share completed frames
with their displays. A single unmodified full-frame live source can go
directly to a muted display player at or below the configured rate.
Transitions, overlays and transforms always use the composition.

Active Stream outputs run on frame deadlines independent of the workbench
refresh rate. Track processors keep only the newest live frame. Generated
tracks feed encoders when available, with canvas capture as a fallback.
Browser sources and Zoom bound work by acknowledging frames. Recording
and stream writes retain order and stop on sustained backpressure.
Show NDI uses its own sender clocks and GPU frame leases.

Stream NDI frames travel on a port between the renderer and the NDI utility
process. Main only opens and closes sessions. The utility process drains each
receiver continuously, forwards audio in order and holds only the newest
picture while two are unacknowledged. A worker reads Program back for NDI
output, with inline readback as a fallback and at most three pictures in
flight.

## Keyboard shortcuts

Cast routes keyboard events to the focused control or panel before page and
workbench commands. Space waits for release on the same target. The native
menu uses the same command definitions and the active editor or panel's
actions. Cast project history, editor drafts and Stream collections have
separate undo owners.

Electron registers [system-wide shortcuts](keyboard-shortcuts.md) for the
workbench. Output bindings follow local channel IDs. Stream reads bindings
from its profile and collection without starting capture devices. Its first
command can start Studio and is delivered once the project is ready. Recording
a binding temporarily releases both sets of shortcuts.

## Checks

`npm run check:architecture` checks import direction and process boundaries.
`npm run check:paths` checks workspace path mappings. Use
`npm run sync:paths` after changing package mappings.

For scoped validation, run `npm run ci -- --app cast`. Add `--only unit` to
run only the selected app's unit tests and related package tests. See
[release setup](release-setup.md) for packaging and release requirements.
