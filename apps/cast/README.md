# LumaCast

Presentation and lyric editing, live playback, NDI outputs and automation.

## Develop

Run from the repository root.

```sh
npm run dev:cast
npm run ci -- --app cast --only unit
npm run typecheck --workspace apps/cast
```

Run `npm run test:coverage` from the root for the full suite. The
`apps/cast` row reports Cast coverage separately from the workspace total.

Use a separate profile when working with real project data. Set
`LUMACAST_DOCUMENTS_DIR` to a scratch directory to keep session logs out of
your normal Documents folder. The CI launch check sets both paths.

```sh
npm run dev --workspace apps/cast -- --user-data-dir=/tmp/cast-profile
```

The assistant's saved key uses Electron safeStorage. On macOS, decrypting it
can prompt for Keychain access. A scratch profile avoids loading that key.

On Windows, the Cast build uses node-gyp and the Visual C++ build tools for
the status bar sampler. CPU shows the application's share of all logical
processors. On supported Windows builds, memory shows the private working
set of Electron and its media helpers. An ≈ marks an estimated reading when
Windows cannot provide every private working set.
Compare readings over several seconds because Task Manager samples separately.

## Editing and playback

LumaCast opens in Show on each launch. Your workspace layout and view preferences are kept.

In Show, taking a slide from a playlist or directly from the Deck bin arms
Program. Left and Right advance Program while you are on the live slide.
Browsing another slide leaves Program alone. Reordering keeps the same slide
live. Removing the live slide clears that selection until you take another.

In **Audio** or **Videos**, use **Add marker** or **M** at each cue. Choose
**More → Sync slides with**, pick a lyric or presentation, then press **Sync**.
Click a marker to change its time or slide. **Detach** keeps the markers.

Playback opens the linked deck in Show and follows the live slide without
changing playlists. If two synced clips play, the last one started leads.
Taking a slide manually or clearing Program pauses sync until you press **Sync** again.

A LumaCast file (.cst) carries presentations, lyrics, themes, overlays, stages
and automations, with the slide triggers and cues they use. With Include media
files on, it carries the media too. Playlists, devices and settings stay on the
computer. Import adds everything in one step and asks only when something
already exists (by name and kind) or needs connecting; Settings › Import &
Export lists what is still to connect. Older files open without their
playlists. Files from this version need an updated copy of Cast.

Changes to assistant permissions cancel running requests and clear previous
session approvals. Editing playback schedules, trigger bindings or existing
cues and automations requires both write and broadcast permission. A damaged
configuration disables the assistant until you choose permissions again.

If the assistant can't confirm delivery, refresh the conversation before
restoring the draft. Restoring a draft leaves it unsent.

Slide review accepts up to 256 slides per contact sheet. Slide images and
contact sheets are limited to 8192 pixels per axis and 16,777,216 pixels
in total. Split large requests into smaller groups.

## Outputs

NDI requires the installed NDI runtime. Build the native addon with
`npm run build:ndi-native` when needed. See
[NDI native setup](../../packages/ndi-native/README.md).

For a Show NDI output, open its More menu and choose **Frame rate**.
The default is 29.97 fps (30000/1001). The 30, 60 and 120 fps choices
use integer rates. Actual moving-image cadence depends on the source,
graphics hardware and NDI receiver.

In Stream, double-click a scene title or press F2 to rename it in place.
Click its thumbnail to choose the scene. Double-click a playlist thumbnail
to transition to it.

In the Stream **Source** library, right-click to rename or delete across all
scenes. Use the Sources panel to edit just one placement. Double-click a
library title or press F2 to rename it. Double-click its thumbnail to add it.

YouTube and Zoom sign-in pages confirm the connection once the app has
verified and securely saved the account.

On Windows and macOS, Zoom output automatically requests a spotlight for
the program feed. If Zoom needs more participants with video on, Cast
keeps sending and retries. The Zoom channel shows any spotlight warning.

For Stream, choose **Settings → Video → Frame rate**. Match the source
and output displays when possible. A 120 fps setting cannot add motion
to a 60 Hz capture. YouTube uses up to 60 fps at 720p and above and up
to 30 fps below 720p. A scheduled stream may impose a lower rate.
Restart Stream NDI after changing the active output format.

The status bar distinguishes frames missed by a display, a Program
capture or the Stream NDI sender from frames dropped or repeated by an
encoder. Repeats can occur when a source is slower than its destination.
The FPS figure counts new video pictures in Stream Program, from its
fastest video. It is hidden when Program shows no video. For individual NDI
senders, check **Settings → Observability** for audio queue drops.

Stream mode starts its host on first use and stores its data under
`<userData>/stream`. See [recording recovery](../stream/README.md#recording-recovery). Packaging needs the verified Stream resources described in
[release setup](../../docs/release-setup.md).

If Program audio becomes unavailable in Stream, the picture stays live
and Cast retries the audio connection every five seconds. If the audio
device closes, reload Cast to reconnect media that was already playing.

See [keyboard shortcuts](../../docs/keyboard-shortcuts.md) and the
[architecture map](../../docs/ARCHITECTURE.md) for shared boundaries.
