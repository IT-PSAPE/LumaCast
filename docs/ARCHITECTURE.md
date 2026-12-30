# Architecture

The npm workspace contains four Electron apps and shared packages. Each app owns
its main process, preload and renderer. Packages cannot import app code, and apps
cannot import one another.

## Apps

| App | Responsibility |
| --- | --- |
| `apps/cast` | Presentation editing, live playback, NDI outputs, automation, recording and streaming |
| `apps/cloud` | Suite installation, updates, version selection and removal |
| `apps/flux` | Non-destructive photo catalog and editing |
| `apps/recast` | Local file conversion, compression and editing |

## Shared packages

| Packages | Responsibility |
| --- | --- |
| `kernel`, `desktop` | Shared primitives and secure Electron main-process helpers |
| `composition`, `canvas` | Visual document and scene model, Konva rendering and editing |
| `agent-model`, `agent-host`, `agent-chat` | The assistant of Cast and Flux: contracts and permission rules (renderer-safe), models, keys and threads in the main process, and the button, chat and settings in the window |
| `commands`, `automation`, `playback` | Command registry, automation runtime and playback decisions |
| `protocol`, `persistence-sqlite` | Cast IPC and validation contracts, SQLite storage and migrations |
| `engine`, `ndi-native` | NDI service and native bridge |
| `photo-imaging`, `photo-native` | Opening, rendering, measuring and exporting photos; the C++ engine underneath, with LibRaw |
| `stream-model`, `stream-host`, `stream-studio` | Stream contracts, main-process services and renderer |
| `ui`, `selection` | Shared controls and selection behavior |
| `media-model`, `media-tools` | Rules for converting, compressing, cropping and trimming media (renderer-safe), and the FFmpeg and sharp work in Node; the app supplies the FFmpeg |
| `photo-model`, `photo-library` | Photo data and catalog |
| `suite`, `installed-apps` | Managed-app registry and release models (renderer-safe); finding and starting the installed apps in the main process |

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

Recording tracks carry a profile and process identity until the writer
releases them. See
[recording recovery](../packages/stream-host/README.md#recording-recovery).

## Assistant

Cast and Flux have the same assistant. Each app supplies two things. Its tools
are `AgentTools` and `AgentRules` in the main process: what they are called,
which permission they need and how they run. `AgentApp` in the window adds the
words for them. Its bridge is `AgentBridge`: the calls and events between the
window and `createAgentHost`. Slides, projects and the action registry stay in
Cast, photos and the catalog in Flux.

A tool can answer with pictures. They are kept as files beside the thread and
go to the model in its provider's own format.

Whatever a tool can change, another can show or read back, so that an agent
checks its own work. A tool that shows something is marked `looks`; how to work
with those is said once for all apps in `packages/agent-host/src/looking.ts`.
Looking is drawn apart from the live output and never decodes a second video
while one is live.

## Sessions

Several copies of Cast on one local network can share a show. The code is in
`apps/cast/main/session`, `apps/cast/renderer/{application,contexts,features}/session`
and `packages/stream-studio/src/remote`. The messages are in
`packages/protocol/src/session.ts`.

One copy hosts and runs every live action. The others send it what the
operator asked for, already resolved to a slide, an item or a value. The host
checks the sender's role when the request arrives, so disabled controls on the
other copies are only a courtesy. Show, Stream and Automation each have one
owner.

Each guest works in a separate session database, filled from the host and kept
current by the host's numbered changes. Nothing in a session writes to the
guest's own library database. Media files the guest receives are kept in its
library folder under their content hash. Guests apply the host's live state
without running automations or schedules, and their media stays silent.

Copies find each other with UDP announcements, which are untrusted and never
change who controls anything. A copy announces its sessions, and once Session
or its account has been opened, its operator's name and ID, so that others can
invite them. The ID comes from a key each installation keeps in
`session-settings.json`.

Joining needs the host's approval, or an invitation from the host. An
invitation names the key it is meant for, and only the copy that proves it
holds that key is let in without a question. A name proves nothing: anyone on
the network can use any name. Both sides of a join still work out the same
six-digit code, but it is not shown at the moment, so nobody checks that no
machine stands between them. After joining, messages are encrypted and tied to
the key each member joined with. Only the host changes who controls what or
answers a request for control. Media requests are signed, but the files
themselves travel unencrypted. A file is checked against its hash when it is
copied into the library, not when it is played directly from the host.

If the host stops answering, the longest-standing reachable member that stayed
awake takes over from its own copy and the live state it last received. If all
of them slept, the one with the newest copy does. Running automation steps,
streams and recordings stay with the lost machine. With two members, a network
split leaves both hosting until they can see each other again.

Hosts that meet compare themselves in one fixed order (`outranks` in
`roster.ts`), so any group that can see each other ends with one:

1. A host that somebody follows, shown by their signature, stays over one that
   nobody follows.
2. A host that is sure stays over one in doubt. A host is in doubt after a sleep
   in which another member could have taken over, or when it took over with a
   copy that may be behind.
3. Between two in doubt, the more recently changed project stays, then the later
   takeover.
4. Otherwise the larger group stays, then the earlier takeover, then the lower
   id.

A member that says it hosts but lets nobody in may be a host that opens slowly
or no host at all. The others cannot tell, so none of them takes over by itself.
After `KEPT_OUT` its operator is offered to continue without it
(`continueWithout` in `client-role.ts`), unless somebody is known to follow it
(`isFollowed` in `node.ts`), or the machine cannot host and nobody else does.
The choice only makes that machine disregard the member until others say
themselves that they follow it, and lasts until the machine is connected again
or, on a new host, until the member has followed it for as long as operators
wait. Machines whose operators choose the same take their turns in the order of
`placeInLine`. The new host tells the member (`/session/continued`). One that
took over itself and has been alone for as long as operators wait gives way. The
first host does not, nor does a member on 0.6.2 or earlier, which cannot be
told: they give way once somebody follows the new host, and otherwise both go
on, as in a network split. If the member took over later than the new host, or
also went on without it, a new host that is alone checks whether the member
really gives it the project (`givesProject`) and then gives way itself. Whoever was asked and
then moves to a host with an older project keeps their own copy.

The copy that gives way is kept so its operator can save it. Members are
approved by the host and trusted after that: when the host and a member have
both slept and nobody else is awake, a member running modified software could
claim to have taken over.

A change belongs to the project it was made in. While a copy joins or leaves,
main refuses calls from a window that has not yet confirmed the switch, and the
renderer drops edits it was still holding. When two operators edit the same
element, each save writes only the fields that operator changed.

## Automations

`AutomationTriggers` watches the clock, timers, overlays, Stream and the page on
screen, and slides and media announce themselves. All of them send one window
event, which `AutomationProvider` turns into runs. Triggers are watched on every
copy of a session, but only the host acts on them.

Cues reach Stream through `apps/cast/renderer/contexts/stream-control.ts`. It
loads the studio when needed and sends the same commands another operator in a
session would (`packages/stream-studio/src/remote`). `StudioControl` runs them
and reports what is live.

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

Show display windows copy completed Konva paints. Outputs go to displays
and NDI only. Stream offers Show's Program, Preview and Stage as sources
instead. Cast draws such a feed only while a source in use shows it,
captures its new paints and refreshes still images once a second for
late subscribers. Stream Program and Preview share completed frames
with their displays. A single unmodified full-frame live source, NDI
included, goes directly to a muted display player at up to 60 fps.
Transitions, overlays and transforms always use the composition. While a
display shows Program, Program and its screen captures run at 60 fps or
the configured rate, whichever is higher. Recordings and streams still
take the configured rate from it.

Show paints when the workbench window refreshes. Windows refreshes a minimised
window once a second, so `renderer/runtime/steady-refresh.ts` paints on a timer
for as long as the refresh stalls.

While a stream, a recording or an NDI output runs, `main/live-priority.ts` keeps
the computer awake and puts Cast's processes ahead of other programs. Only
Windows allows the second without an administrator.

Active Stream outputs run on frame deadlines independent of the workbench
refresh rate. Track processors keep two frames of a steady input ready, so that
one that comes early or late is neither lost nor shown twice. That delays the
picture by about one frame. Any other input shows its
newest frame. Generated
tracks feed encoders when available, with canvas capture as a fallback.
Browser sources and Zoom bound work by acknowledging frames. Recording
and stream writes retain order. A recording stops on sustained
backpressure. Show NDI uses its own sender clocks and GPU frame leases.

The renderer encodes a stream once, for the service itself, straight from the
finished picture (`stream-studio/src/output/encoded-program-recorder.ts`). Each
frame has an evenly spaced slot, a missed one repeats the last, and up to 16
wait for a busy encoder. FFmpeg in main then only copies the video and encodes
the sound. Where the system cannot do that, where it fails, or for an NVIDIA,
Intel or AMD encoder or a quality target chosen in the settings, a
MediaRecorder captures the programme and FFmpeg encodes it again. Either way
FFmpeg spaces the sound evenly. A second
FFmpeg process only sends. Between them `stream-backlog.ts` holds up to two
minutes or 256 MB, so the encoder never waits for the network. After a lost connection
the next one starts at a key picture two seconds before the break and catches
up as fast as the network allows. Viewers may see a moment twice.

When the recorder or the encoder fails, main starts a new encoder and asks the
renderer for a new capture, while the sender goes on. Each encoder's work gets
a connection of its own. A connection that stays 15 seconds behind gets the
bitrate that got through. A computer that cannot encode fast enough gets 720
lines. After five minutes without trouble, the next encoder is at full quality.

A live YouTube stream stays open through all of this. LumaCast ends it only
when the operator does, when LumaCast closes or after five minutes without a
connection. After a crash it can be taken up again from the channel. YouTube
cannot start an ended stream again, so it leaves the list at once. One that
never went live stays on it.

On the video layer, the last video plays on until the one that replaces it has
started or failed, for five seconds at most, so neither picture nor sound is
missing in between.

Show and Stream have separate video players, both on the browser's decoder.
They share the way past a damaged spot (`packages/playback/src/media-recovery.ts`):
load the file again and go on just after it. Each spot is passed on its own,
and only a file that plays nowhere is given up.

An online video is a browser source that opens the platform's own embedded
player, or the page itself, and shows nothing but its video. A script in an
isolated world finds the video, brings it to the front and is asked again
four times a second to play, pause, seek or loop it, so the player's own
code cannot take over. It never downloads or unpacks the media: adverts
play, and videos that need a sign-in or forbid embedding do not. Program
and Preview share one page, and so one position, for each video.

Stream NDI frames travel on a port between the renderer and the NDI utility
process. Main only opens and closes sessions. The utility process drains each
receiver continuously, forwards audio in order and holds only the newest
picture while two are unacknowledged. Pictures stay in the 4:2:2 form NDI
decodes to, except those with alpha, which arrive as BGRA. A worker
receives them and writes them to the source's track, so the interface
thread handles only audio and signal state. For NDI output, another worker
reads Program back each time it finishes a picture the output needs, with
at most three in flight. With no receiver connected, it sends one picture a
second. Both fall back to running inline.

Add Source shows a still of each NDI sender and camera. It opens at most two
senders, without sound and at NDI's lowest bandwidth, or one camera at a time,
and closes each once it has a picture. These receivers have their own limit, so
they never use up a live source's place. A camera that a source already runs is
read from that stream.

## Loading ahead

`MediaResidencyBoundary` loads what the next slide needs, then what an operator
may show next: the media the pointer rests on in the bin, or else what the next
slide's automation puts on, and the overlays shown or pointed at lately. Those
standby pictures share one budget inside the image cache and always give way
to a slide's own. NDI output windows have their own cache, so each scene they
receive lists the same pictures. Stream keeps a few hidden images and videos
of its current scenes loaded; live sources still open when shown.

An overlay whose picture is not ready waits for it, up to `MAX_OVERLAY_WAIT_MS`.
Until then its `startedAt` lies in the future and nothing of it shows. Only the
host of a session decides when it starts; guests follow the shared time.

Most pages and dialogs outside the first screen load through `lazyAhead`, which
fetches them once the project is open.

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
