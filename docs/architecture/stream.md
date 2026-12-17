# LumaStream architecture

Per-app architecture for `apps/stream`. Shared layering rules are in [../ARCHITECTURE.md](../ARCHITECTURE.md).


`apps/stream` is a standalone, private, Windows-first live production app
(ADR-0052). It has its own sandboxed Electron main/preload/renderer boundary and
does not import OBS or `libobs`. Main owns capture-source authorization,
named scene-collection persistence, media imports, and recording-file writes.
The renderer uses a typed `window.streamApi` bridge and renders scene layers
into a canvas for preview, program output, and recording.

The code is split into three shared packages so another app can reuse it: `packages/stream-model` (IPC contract, shared types, `createStreamApi`), `packages/stream-studio` (the renderer, plus its exported `styles.css`) and `packages/stream-host` (the main-process services, native helpers, `vendor/`, `third-party/` and packaging scripts). `apps/stream` keeps the shell: `main/index.ts`, `preload.ts`, `window.ts`, `data-directory.ts`, `renderer/App.tsx`, `main.tsx`, `chrome/title-bar.tsx` and the app-shell CSS. Each package's only public entry is `src/index.ts`. Paths in the sections below that start with `renderer/` live in `packages/stream-studio/src/`, `main/` in `packages/stream-host/src/` and `shared/` in `packages/stream-model/src/`.

`StreamStudioProvider` owns the running studio: project, sources, outputs, and the one Program canvas, which stays mounted whether or not a monitor shows it. Each app puts its own layout inside: LumaStream's docks, or LumaCast's Stream mode (ADR-0146). Window shortcuts and the native menu are opt-in hooks (`useStreamShortcuts`, `useStreamApplicationMenu`) because LumaCast shares its window with other modes. The stored project may carry `playlists`, ordered lists of scene IDs; a project without them reads as one playlist of every scene.

The studio's folders are `application`, `chrome`, `dialogs`, `docks`; everything else is grouped by domain: `canvas/` (composition, stage media, hit testing), `audio/` (mixer, routing and worklet processors), `source/` and `scene/` (pure source and scene models), `layout/` (workbench geometry), `popout/` (multiview and projector windows), `output/`, `shared/`, plus `features/*` hooks behind index entry points. Settings objects arriving over IPC (recording output, stream output, stream service, project) are decoded by `packages/stream-host/src/ipc-validation.ts` in the handler table before they reach stores or FFmpeg argument building.

Manual streaming keys belong to a specific preset server or exact custom URL.
Changing the destination restores only its own key. A custom RTMP URL without
a separate key must include both the application path and stream key. SRT and
RIST may use a URL without a separate key.

The host encrypts keys and the custom URL together using Electron safeStorage.
Without secure storage they remain available for the current session and the
settings save reports that they were not persisted. On the next save, version 1
settings are written in the encrypted version 2 format. Version 1 used one
shared key, so its destination cannot be established reliably. Operators must
enter a new key, enter a complete custom URL without a separate key, or discard the old key
before starting manual output. The old key is never used.

If existing encrypted credentials cannot be read, the host refuses to replace
the settings file. Unlock the system keychain and reload streaming settings
before saving. Changes made while locked apply only to the current session.
This also applies when encryption becomes unavailable after credentials were loaded.

NDI discovery, receive, and Program output use the optional `@lumacast/ndi-native`
bridge through a dedicated Electron utility process (ADR-0119). Trusted-renderer
IPC validates bounded frames and opaque session IDs; native failures reject
pending calls without taking down the main process. NDI input becomes a canvas
capture stream plus a Web Audio destination in the existing resource bank, so
composition and Program audio gating use the same paths as other captures.
Receive loops read one frame at a time. Program output serializes video sends,
allows one audio packet in flight, and downsizes to fit 1080p. The utility host
caps sessions and main caps queued video payloads. Outputs are session-only and
start explicitly; no saved project can start a network broadcast automatically.
The main production window disables background throttling so its composition
and capture timers continue when covered or minimized. Neutral canvas filters
use the unfiltered drawing path to avoid unnecessary video readback.

Capture audio enablement and the selected camera audio device are part of
resource identity. Staged audio-input changes therefore preserve Program's
current capture until Transition. Camera video and audio are acquired separately;
audio failure leaves the video track usable. Camera audio requires an explicit
input or one unique input with the same reported device group. Display capture
can combine video with explicitly selected application audio or the system mix
on supported Windows/macOS hosts. Audio is off by default; the picker
records its mode and application path. A failed audio helper leaves video live
and reports the audio error without changing modes.
Window capture is video-only because the available native audio paths are scoped
to an app/process tree rather than an individual window. Shared mode resolution,
renderer acquisition/attachment, and main's display-media grant suppress legacy
window audio settings without substituting app or system audio. Live legacy audio
routes are stopped while video stays active. Browser sources provide isolated
page audio through their own webContents media-source ID (ADR-0121).

Studio Mode keeps the persisted project as the editable draft and renders
Program from a separate, session-only snapshot of the selected root scene, its
recursively referenced scenes, source/audio configuration, and output
configuration. The snapshot is seeded from the loaded project and changes only
through an explicit Transition; a changed configuration can be transitioned
even when the scene ID is unchanged. Draft edits, undo, and redo do not alter
the on-air snapshot. Transition moves the outgoing scene into Preview when its
draft still exists. While an outgoing visual transition is running, its
snapshot remains retained and another Transition is blocked until the fade
finishes. Outside Studio Mode, Program follows the existing live-edit behavior.
Program state is volatile and is rebuilt from the loaded project after restart
because Stream outputs stop when the app closes.

Runtime resources use session-local UUIDs. Video/audio assets, ordered slideshow
or presentation page lists, and normalized browser URL plus viewport identify
shared stateful resources across logical source IDs. Native inputs use source
identity and capture binding. Adding an existing native input retains its
capture resource lineage and descriptor in a new scene occurrence. A changed
resource descriptor gets its own staged resource. Transforms and mixer controls remain authored per
source. Shared runtime frames and status fan out to every logical alias.
Visible Program configuration wins over outgoing and Preview configuration;
hidden aliases do not retain runtime ownership. When multiple visible sources
in one scope share a runtime, the source with the lowest origin source ID in
stable code-point order owns its shared transport and audio settings, regardless
of scene, group, or reference traversal order. Native capture tracks and
their mixer routes stay warm while an effectively visible reference remains in
any draft, Program, or outgoing graph, even when outside the current view.
Camera and microphone capture is acquired only when the source enters an active
view scope; moving between scenes or thumbnails does not tear down an existing
capture, while deleting or replacing its last graph reference releases it.
Browser pages open on their first active view and then remain while referenced
by any draft, Program, or outgoing graph, preserving DOM and navigation state.
Inactive visible pages are throttled. Hiding or deleting the last effectively
visible reference closes them; showing a hidden browser again reloads its page.
Preview interaction sends bounded pointer, wheel, and key events to the hidden
page using CDP, with crop/rotation/output coordinate mapping. Runtime UUIDs and
resource state are not persisted, so the native IPC UUID contract remains
unchanged.

Resource ownership is separate from render and playback activation. Live camera
and browser frames draw in active Preview and thumbnail scopes. Only Program
media playback and slideshow clocks advance; retained outgoing visuals may
continue through the end of their transition. Browser page audio and every
audio output sink, including the local monitor, are gated to Program. Source
audio meters in the Sources list are pre-fader, so they show capture activity
independently of mute and volume. The mixer shows the same level after volume,
on the scale its volume handle uses. Mute, volume, balance, monitoring, and track
routing reach Program at once (`withDraftMixer`). Transition switches audio to the
incoming Program when it begins. Unavailable cameras show standard color bars,
missing images show a broken-image placeholder, and unavailable audio/source
rows report their state; brief color-coded action notifications replace
status-bar error text at the bottom right.
Scene thumbnails draw through the shared compositor and resource bank at
reduced resolution, at most about 10 frames per second while visible, without
creating independent media players.

On Windows, Desktop Audio Capture reuses the trusted display-media request
handler for system loopback. The renderer requests a display after a user
gesture, stops its video track, and routes the remaining audio track through
the existing mixer. The source persists with its scene, but Windows requires a
new user gesture to start capture after the source stops or Stream restarts;
the current Electron loopback path captures system audio rather than selecting
an individual output device or application.

Application Audio Capture uses a Stream-owned .NET 8 WASAPI process-loopback
helper on Windows and a Core Audio process-tap helper on macOS 14.2 or later.
The catalog groups process trees under GUI app roots and requires audio-session
evidence plus a visible, non-minimized window. It is a picker filter, not a
capture authorization boundary. Main validates the selected PID/path syntax;
the native helper checks that live PID against the expected executable path.
Both helpers emit 48 kHz stereo float PCM. macOS uses a tap-only aggregate so
the physical output device's clock cannot change the captured PCM's playback
rate. Its capture callback admits complete blocks to a fixed 96,000-byte queue;
a nonblocking writer preserves FIFO order. Overflow or 250 ms without output
progress while audio is pending ends capture with a diagnostic. Explicit stop
aborts pending PCM and joins the writer after callbacks have quiesced. Kernel
pipe buffering is separate from this application queue.
The scene stores the executable path, not
the PID, so process identity is transient. Standalone Application Audio requires
a new live selection after restart; display capture restores combined app audio
only when the saved path uniquely matches a live catalog entry. Main owns one
capture child and transferred MessagePort
per source, and stops the child when the source is stopped or its renderer
connection closes. Five consumption-based credits bound outstanding PCM to
38,400 bytes across the renderer relay and worklet; only worklet consumption returns
credit. Main uses one fixed packet-assembly buffer and stops pulling stdout
when credit is exhausted. A 250 ms oldest-packet deadline fails a stalled
consumer. The mixer resumes and confirms worklet activity before helper launch.
The trusted renderer exposes the worklet output as a MediaStream and routes it through
the existing mixer for source processing, monitoring, metering, and track
routing (ADR-0106).

Text sources persist their content, foreground color, and text styling with the
scene. The Canvas renderer wraps explicit and width-constrained lines inside
the source transform, clips all drawing to those bounds, and supports font
family and size, bold/italic, horizontal/vertical alignment, outline, shadow,
and a translucent background. Older sources receive the default style during
project decode; text is rendered using fonts installed on the host (ADR-0107).

The Windows helper is a self-contained x64 executable and rejects capture on
Windows builds older than 20348; process listing is not itself a guarantee that
capture is supported. Stream's development and Windows packaging scripts
publish the helper, and the Windows installer includes it as an application
resource. Live PCM capture still requires runtime verification on a supported
Windows host. This path captures a selected process tree, not an output-device
endpoint or all system audio.

Display and Window Capture sources persist their latest capture ID plus separate
target clues (display ID or window title and app icon hash). Live tracks are
session-only. Active sources re-enumerate and restore only a unique safe match
after startup or a lost track; missing or ambiguous targets require manual
selection. Automatic capture uses a fresh one-shot main-process authorization
for desktop media, separate from camera/microphone permission. Properties expose
Reconnect Capture when the track is absent and Change Capture while it is live.
Both actions use the trusted user-gesture picker; selecting a replacement binds
the new track to the existing source ID and keeps the source's saved scene
properties. Cursor mode is initialized from the saved source and persisted if
changed in the picker. A capture binding generation distinguishes explicit
replacement from automatic refresh so a recycled native ID cannot revive a
previous session (ADR-0104).

Media sources persist their loop, reset-on-entry, and end-frame settings
with the scene. `RuntimeVideoBank` binds each resource for its runtime lifetime
and starts media video/audio playback only for Program and retained outgoing
visuals. Preview shares the current frame when its resource is already on air.
An explicit Preview audition opens one isolated, muted decoder and draws its
video only in Preview. Leaving Program pauses playback and returning
resumes it. Reset on entering Program is opt-in for media, browser, slideshow,
and presentation sources, and does not reset continuously active resources.
Collection changes remount the bank and clear runtime cursors and sessions;
profile changes keep matching resources alive while applying output settings.
Hiding every alias unmounts the player and releases its decoder and mixer route.
A per-bank metadata cache restores seekable media's playhead and paused/ended state on re-show unless entry reset is
enabled; hidden slide cursors remain until their final graph reference is deleted.
Canvas composition
omits the last video frame when the source's end-frame setting is enabled
(ADR-0102, ADR-0118).

Image slideshows import multiple images atomically. Presentation sources import
local PPTX or PDF into ordered managed PNG pages through a bounded worker;
conversion uses office-kit and PDFium without an installed office suite or
network service. The packaged native renderer reads bundled fonts staged outside
`app.asar`. Pages are static and travel with portable collection bundles.
Previous/Next/Reset update a shared runtime cursor immediately in every matching
Preview, Program, and outgoing view, without mutating project or snapshot
configuration. A saved legacy page index seeds the cursor only once. Automatic
advancement is explicit opt-in; manual navigation pauses it until explicitly
resumed. Cursor state survives scene changes while a graph reference remains
(ADR-0120).
The stage toolbar places transition settings and the action on the left and a
single picker for visible video, audio, presentation, and slideshow sources on
the right. Playback controls follow the selected source and scope. Shared slide
cursors apply to both views. Studio Mode and the
Program projector live beside Settings in the title bar.

Canvas editing snaps to canvas/source edges and centers within six CSS pixels;
Alt bypasses snapping. Shift locks aspect ratio on resize handles, while
Command (macOS) or Ctrl (Windows/Linux) crops the visible source without changing
its pixel scale. Guide coordinates account for output letterboxing. Transform
shortcuts respect source and ancestor locks.

The main process stores a validated collection index plus one project JSON file
per collection under Stream app data. Profiles are stored separately in
`profiles.json` and own output settings and global output hotkeys; the active
profile is applied to whichever scene collection is open. Scene-switch hotkeys
are stored with their collection because their targets are collection-specific.
The main-process hotkey manager registers profile output shortcuts and
collection scene/source shortcuts through Electron's global shortcut API.
Scene IDs are dispatched to the renderer through the normal scene selection
path so Studio Mode keeps its Preview/Program behavior. On first
load, Stream creates Profile 1 from the active collection's saved output
settings and output hotkeys. Saves
are serialized and include both collection and profile IDs, so stale renderer
saves cannot overwrite a newly selected profile. Collection switching flushes
the current project before changing the active ID. The renderer queues each edit
synchronously under its API session and collection/profile owner; a single
250 ms autosave drain serializes revisions and retains failed writes for retry.
On ordinary close, quit or reload, main confirms live outputs, including Stream
NDI. The mounted studio commits pending settings and flushes the project before
stopping recorders. It acknowledges the request once recording tails and pending
replay saves have finished. Main drains the stores before teardown. A failed
save or a 10-second renderer timeout keeps the window open. During a progressing
export, main offers cancellation and the encoder has a two-minute idle timeout.
Windows session end and termination signals skip confirmation and retain tracks
for recovery when export would delay exit. A crash can lose unsent renderer
data. The host ends the lost page's outputs and finalizes accepted data
(ADR-0150).

Collection writes check formatted UTF-8 bytes against the 32 MiB file limit
before replacing data. Older oversized collections up to 128 MiB can open
for reduction. Larger files are left intact.
Initial project-load failures retain window chrome and offer Retry; late load
responses from replaced sessions or superseded requests are ignored.
Startup migrates the previous
single `scene-collection.json` file without deleting it. Switching profiles or
collections is blocked during streaming, recording, replay or NDI output. A collection
switch also stops capture tracks, clears mixer routes, and releases the previous
collection's browser sources. Profiles import and export through a versioned
`.lumaprofile` JSON document; main limits file size and validates the complete
output and hotkey payload before adding it. Name collisions receive a unique
imported name. Imported media is shared across collections in the app-owned
media directory (ADR-0064, ADR-0088, ADR-0089).

Imported images, video, and audio are copied into Stream's separate app-data
`media/` directory. Sources persist an opaque media ID and extension; the
`lumastream://media/` protocol serves only those IDs from that managed directory
and supports byte ranges for seeking. Native file drops use the same managed
importers, group several image files into a slideshow, and target the scene
selected at drop time. Image Slideshow sources persist an ordered
list of managed image IDs, a slide duration, and a loop setting. The renderer
loads those assets into the existing image staging map and selects a frame on
the composition clock; collection bundles include each referenced slide and
remap its IDs on import (ADR-0094). Display/window selection is mediated by
main and granted to the trusted renderer for a short-lived, one-use request.
Camera and microphone sources enumerate devices after Chromium grants media
permission, store the selected opaque device ID with the source, and request the
saved device when that source is visible in Preview, Program, a thumbnail, or
multiview. Display and
window sources persist cursor capture as Always, Only when moving, or Never;
older collections default to Only when moving, and live track changes use the
screen-capture cursor constraint (ADR-0077). The trusted
renderer obtains the tracks through `getUserMedia`; labels remain presentation
data. Camera, microphone, and Windows system-loopback tracks feed the renderer
audio mixer. Each source can route to any of six independent program buses after
its source fader, processing, and balance controls. The program bus then splits
to the local monitor; Studio preview sources stay out of every program bus and
the local monitor until transitioned. Per-source monitoring can be Off, Monitor
Only, or Monitor and Output for Program sources. Older collections default source routing to Track 1. When a saved
monitoring choice is absent, audio/video files default to Monitor and Output
so their audio is audible locally; camera, microphone, and other capture
sources default to Off to avoid feeding live input back to the speakers. Saved
choices, including Off, take precedence (ADR-0066, ADR-0087, ADR-0118). Recording
uses one video-only WebM recorder and one audio-only recorder per selected track.
Main writes each stream to its own temporary WebM file, then the pinned FFmpeg
executable maps the streams into one selected WebM, Matroska, or MP4 file. This
keeps track routing independent despite Chromium's one-audio-track MediaRecorder
output. Finalization publishes the requested file only after success; on failure,
Stream preserves recoverable per-stream WebM files (ADR-0065, ADR-0087). Pause
and resume operate across the video recorder and every selected audio-track
recorder as one session. Elapsed recording time excludes paused intervals, and
stopping a paused session stops every paused recorder before normal finalization
(ADR-0097).

Scene collection editing supports create, rename, duplicate, and delete. A
duplicate receives a new scene ID and new IDs for each source; live capture
tracks are cloned so the two scenes can be edited independently. Deletion stops
the removed scene's capture tracks and is disabled for the final scene
(ADR-0059).

Scene collections can also be imported or exported as `.lumacollection` ZIP
bundles. Export includes each referenced image, video, or audio asset once.
Import stages entries under a temporary directory, caps archive, manifest, and
expanded sizes, rejects paths outside the bundle layout, checks SHA-256 hashes,
and assigns fresh opaque media IDs before activating the collection. The main
process owns file dialogs and archive access; imported project data still passes
through the project decoder (ADR-0091).

The renderer keeps a bounded, session-local undo/redo history for scene edits,
source settings, transforms, visibility, and scene selection. Rapid edits within
500 ms coalesce into one step; switching workspace resets the history. Project
autosave remains the persistence boundary (ADR-0092).

Source copy/paste is session-local. A pasted source receives a new source ID and
an offset transform while retaining references to media already managed by its
scene collection. The scene dock also exposes delete and fit, stretch, center,
and reset transform actions; Ctrl+C/V, Delete, and Ctrl+F/S/D/R mirror these
operations (ADR-0093).

Audio sources from the live/program scene feed their selected program tracks.
Sources in the Studio Mode preview stay out of those buses and local monitoring
until transitioned to Program (ADR-0060, ADR-0118). Streaming selects one of
the six buses; recordings can mux any
combination of them into separate audio streams (ADR-0087). A zero-offset
ConstantSource keeps every bus producing silent samples when no sources are
attached; otherwise Chromium's VP9/Opus MediaRecorder can wait indefinitely
without producing WebM chunks. The silence source has no monitor route and
closes with the mixer.

Per-source audio settings include a gain filter, optional microphone neural
noise suppression, noise gate, downward expander, compressor (threshold and
ratio), and limiter. Gain is applied in linear amplitude from a persisted
decibel value before compression (ADR-0083). RNNoise runs in a 48 kHz Web Audio
worklet before the source fader and can be inserted or removed while capture
remains live (ADR-0082). The mixer applies a persisted left/right balance with a Web Audio
stereo panner before splitting each source into program and monitor routes;
older sources default to center (ADR-0080). The renderer loads an AudioWorklet
processor for the gate and expander before the compressor, and applies the
compressor and limiter with Web Audio
dynamics compressors. Gate settings include open and close thresholds, attack,
hold, and release. Expander settings include threshold, ratio, attack, and
release. Older collections default these filters off and gain to 0 dB. Settings
persist with the source and are validated by main (ADR-0061, ADR-0070, ADR-0071,
ADR-0082, ADR-0083).

Local monitor routes end at the mixer's AudioContext and can select an OS audio
output device without changing the MediaStream destinations used for program,
recording, and streaming audio. The selected device ID is persisted as an
app-local preference outside scene collections and profiles. Electron grants
speaker-selection only to the trusted main renderer; a disconnected or rejected
device falls back to System Default until the saved device is available again
(ADR-0108).

Recording destination and filename format are machine-local preferences rather
than output-profile data. Main chooses the recording folder through a native
directory picker and stores the selection atomically. Both recordings and saved
replays use the configured folder and filename format; generated collisions add
a numeric suffix instead of replacing an existing file (ADR-0110).

Output profiles hold independent base-canvas and scaled-output dimensions, frame
rate, streaming and recording encoder/output settings, selected audio tracks,
and global hotkeys.
Scene collections hold scenes and their sources. Main validates track IDs and
rejects duplicates; profiles seeded from older version-1 projects preserve
their saved output configuration, and older projects default streaming and
recording to Track 1 (ADR-0062, ADR-0063, ADR-0065, ADR-0087, ADR-0088).

Browser sources persist an HTTP(S) URL. Main opens each page in a hidden,
sandboxed offscreen `BrowserWindow` with no Node integration, blocks popups and
non-HTTP(S) navigation, and sends JPEG frames to the trusted renderer over the
typed IPC bridge at up to 15 FPS. The canvas compositor draws those frames like
other visual sources. Browser page audio is muted by default. When Capture Audio
is enabled, main creates a WebContents capture ID scoped to the trusted renderer
and grants display-capture permission only during its short validity window; the
renderer captures an audio-only tab stream and routes it through the source
mixer. Browser viewports are capped at 1920×1080 before JPEG transfer
(ADR-0058, ADR-0074).

Replay Buffer uses a video-only `MediaRecorder` on the same program canvas and a
separate audio-only recorder for each selected recording track. The renderer
retains complete WebM packets for the configured window (5, 15, 30 or 60
seconds), with a five-second keyframe allowance and a 128 MiB limit per track.
Save Replay aligns audio to the selected video keyframe and rebases timestamps
before sending each track to the recording store for the chosen container.
Stopping the buffer releases the media (ADR-0054, ADR-0087, ADR-0150).

Global hotkeys for opening stream controls and toggling recording/replay are
stored with the active output profile. Collection-specific scene-switch and
source-visibility hotkeys are stored by scene or source ID with the collection.
Main registers all configured accelerators through Electron `globalShortcut`,
rejects conflicts across all three groups, and restores the previous set when
the OS reports a conflict. Scene-switch events use normal scene selection;
source-visibility events toggle the matching source through the renderer's
source update path. Deleting a scene or source removes its binding, and scene
edit undo/redo includes these bindings (ADR-0063, ADR-0088, ADR-0095, ADR-0096).

Each visual source may persist brightness, contrast, saturation, opacity, and
blur values. The canvas compositor applies these per-source color-correction
filters while drawing; main validates their ranges as part of scene-collection
decoding (ADR-0055). Capture, camera, image, browser, and video sources may
store crop values in source pixels; the compositor crops before scaling the
remaining frame into the source transform. Those sources may also persist a
chroma key color, similarity, and smoothness. The renderer passes the cropped
texture through a WebGL shader before it enters the 2D program compositor; main
validates the saved values (ADR-0067, ADR-0068).

Live RTMP/RTMPS, SRT, and RIST output capture the program canvas and selected program
audio bus as WebM chunks in the renderer. Main passes those chunks to a pinned,
shared LGPL FFmpeg build through stdin; FFmpeg re-encodes H.264/AAC and sends
FLV for RTMP/RTMPS or MPEG-TS for SRT and RIST to the configured endpoint. The
destination is transient, IPC accepts only the validated stream session, and
status updates omit the endpoint and raw engine
errors. The runtime is resolved only from Stream's bundled media-engine
directory, never from `PATH` (ADR-0053). If the encoder process exits
unexpectedly, Stream retries with bounded exponential backoff. Each replacement
requests a new recorder generation with a fresh WebM header. Main rejects stale
media from earlier generations. Stop cancels pending retries (ADR-0150).
Stream and MP4 recording settings
persist an H.264 encoder family, rate-control mode, encoder quality, optional
Media Foundation hardware encoding, and keyframe interval. The encoder argument
builder translates those settings to Media Foundation, NVIDIA NVENC, Intel Quick
Sync, AMD AMF, or software OpenH264 options. The selected family is compiled
into the pinned LGPL FFmpeg build; hardware families still require a compatible
device and driver. MP4-only controls stay inactive for WebM and Matroska output
(ADR-0073, ADR-0075).

The renderer currently provides scenes, reusable Scene sources, layer
order/visibility, nested source groups, direct canvas positioning, resizing, and
rotation around each source center, Studio Mode,
Cut/Fade/Swipe/Slide/Fade-to-Color transitions, image and media playback,
per-source crop, six-track source routing, selectable stream audio, multitrack
recording, audio levels/mute/volume, compressor/limiter controls,
and independent base-canvas dimensions at 320–16384 by 180–16384 and
output-scaled dimensions at 320–7680 by 240–4320 (even pixel dimensions), plus
1–240 FPS including fractional rates. Sources are positioned in
base-canvas coordinates; rendering contains that canvas within the output
dimensions without changing its aspect ratio. Recording and live output use the
scaled dimensions, while legacy projects default their canvas to their former
output dimensions. Live and MP4 encoding preserve fractional frame rates;
keyframe intervals map to whole frame counts (ADR-0109).
RTMP/RTMPS, SRT, and RIST streaming use the bundled FFmpeg output engine; SRT
URLs select MPEG-TS muxing and accept FFmpeg protocol options in the query
string. RIST URLs also accept FFmpeg protocol options. All transports add
configurable video and audio bitrates, rate-control mode, encoder quality,
keyframe interval, optional hardware encoding, and live bitrate status. MP4
recording has its own encoder settings. The main process can remux selected MKV
or WebM recordings to MP4 by stream-copying compatible codecs into a temporary
file beside the chosen destination, then publishing it only after FFmpeg
succeeds (ADR-0099).

Provider docks select destinations without starting output. Their persisted
YouTube broadcast ID and Zoom meeting ID form the selected destination set;
Controls starts those outputs independently and retains per-output stop/error
handling. An empty set opens the manual RTMP destination dialog. Saved manual
credentials do not silently add another destination to a provider start.
An initial 30-second deadline requires FFmpeg transport progress across startup
retries. It distinguishes missing recorder input from encoder/output startup
failure, then clears on progress; provider confirmation remains independent.
Destination changes are locked while any output connects or runs. Zoom's typed
connection phase distinguishes joining from Production Studio startup; elapsed
time begins when the renderer starts sending media. Canvas frames are copied in
their native RGB channel order and converted to full-range I420 for the existing
SDK senders. Media buffers are copied to `MessagePortMain`, because ArrayBuffer
transfer lists drop the message payload ([Electron #34905](https://github.com/electron/electron/issues/34905)).
The existing SDK bridge does not collect participant counts.
YouTube's output lifecycle is independent of API-reported health and viewer
metrics. The selected authorized broadcast ID scopes metrics; manual keys do
not identify a video. Zoom reserves its single output before credential lookup;
shutdown cancels that attempt, and late results cannot replace a newer session
or initialize output for a closed/replaced window. Zoom's native sender-stop
event fails and tears down its output session, while callbacks after explicit
stop are ignored. The native addon reserves its singleton for one Node-API
environment until platform teardown completes. Its short ownership lock is
never held across SDK calls. Environment cleanup closes event delivery before
stopping the SDK; queued payloads are reclaimed even when JavaScript is gone.
Audio accepts only complete interleaved PCM frames. NDI remains
a local Program sender, with starting/stopping surfaced in both its dialog and
Controls.

Replay Buffer retains up to 60 seconds of the program output for saving. Per-source
color correction, opacity, blur, HTTP(S) browser page
rendering, configurable global output hotkeys, per-source audio monitoring, and
chroma key and neural microphone noise suppression are available. Camera sources
persist device-default or common resolution and frame-rate requests; the browser
applies them as ideals and refreshes device lists on hot-plug changes (ADR-0100).
Dedicated game capture, plugins, and full filter-catalog parity are outside Stream's
current scope. Virtual camera is deferred; other advanced output controls remain
unimplemented, and the app is not yet at OBS feature parity. Stream remains
outside the managed-product catalog (ADR-0090).

The production workbench places the program/preview canvas across the top and
keeps Scenes, Sources, Audio Mixer, and Controls in dock panels along the bottom.
Scene transition selection and duration sit beside the preview. Studio Mode's
Transition action sends the preview scene to program; stream,
recording, and replay actions stay in Controls (ADR-0076). The preview measures
its available work area and contains the output canvas at the configured output
aspect ratio, including in Studio Mode; pointer-based source editing uses that
fitted canvas rectangle. Source transforms also have numeric position, size, and
rotation fields and fit, center, and reset actions; fitting uses the source
dimensions and preserves its aspect ratio (ADR-0079, ADR-0115). Source Properties
includes a canvas-relative placement map. Add Source uses a centered gallery of
existing inputs and a source-type sidebar. Collection, scene, and settings
popovers are rendered outside clipped docks and reposition to the
available viewport space. Source locks persist per source and prevent pointer,
keyboard, and transform-panel geometry changes while leaving visibility and
layer order editable (ADR-0081). Groups preserve child stacking and source IDs
inside the project tree, inherit visibility, and move, scale, or rotate their
visual children as a unit. Group contents remain in scene canvas coordinates;
grouped audio keeps its existing per-source routes. Groups may nest to 32
levels. Rotated leaf bounds account for the axis-aligned envelope, and legacy
source transforms default to zero rotation (ADR-0114, ADR-0115).
Scene sources point to another scene and composite its canvas inside the source
transform, so captures, media elements, and audio routes retain their original
source IDs. Referenced-scene surfaces are
sized to their transformed bounds and capped at 16 megapixels per source. Hidden
Scene sources suspend their referenced scene's visuals and audio; deleting a
referenced scene removes its reference nodes. The validated scene-reference
graph rejects missing targets, cycles, and chains deeper than 32 references,
and rendering guards against malformed in-memory cycles (ADR-0113).

The monitor's multiview mode renders the program plus every scene preview at a
reduced resolution and enables visible capture sources for all scenes while it
is open. It enters Studio Mode so selecting a scene changes only the preview.
Program audio routing and the full-resolution program canvas remain bound to
the live scene for recording, streaming, and replay capture (ADR-0084).

Recording, streaming, replay, and the program projector share a persistent
full-resolution output canvas that is independent of monitor layout changes.
The provider also keeps a full-resolution Preview canvas while a projector or
Multiview needs it. This keeps the same capture alive when switching to Show.
The Preview projector closes when Studio Mode ends. Both projectors keep the configured
aspect ratio with letterboxing when their window shape differs. The window-open
policy admits only inherited-origin blank documents; other renderer popups
remain denied. Projectors reuse existing canvas and capture sources rather
than opening another display, camera, or browser-source session (ADR-0086,
ADR-0111).

## Pipeline health, data loss, and recovery (ADR-0133)

The streaming encode path runs in the renderer (`MediaRecorder`, one IPC write
per chunk). `ChunkHealthMonitor` (`packages/stream-studio/src/features/streaming/chunk-health.ts`)
measures chunk spacing, jitter, IPC queue depth, and stalls per output; the
status bar warns when a stall (3 s without a chunk) or backpressure (3 queued
writes) occurs and the LIVE item's tooltip carries the figures. If a reconnect
discards media, `StreamOutput` flags later statuses with `dataLoss`. The title
bar and Controls dock keep a warning until the output stops. Recordings that fail to
finalize leave hidden `.lumastream-recovery-*.webm` files; on launch a dialog
lists them with Recover and Discard (`packages/stream-host/src/recovery-files.ts`).

`npm run e2e:ci --workspace apps/stream` runs the headless recording smoke
(`tests/apps/stream/e2e/ci-recording.smoke.mjs`); it needs a display, so use
xvfb on Linux CI.

