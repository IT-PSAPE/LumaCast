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

The assistant's provider keys, and the key other apps connect with, use
Electron safeStorage. On macOS, decrypting them can prompt for Keychain
access. A scratch profile avoids loading them.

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
Export lists what is still to connect. A file named only by its path counts as
to connect, unless this project already uses it. Older files open without their
playlists. Files from this version need an updated copy of Cast.

## Automations

An automation starts from a slide, item, overlay or media, a time of day, a
timer, a Stream scene or output, a page being opened, or LumaCast starting. Its
cues control Show, timers and Stream. A Stream cue starts Stream first when it
is not running, and finds a scene by name on another computer. Times of day use
the computer's clock and are skipped while LumaCast is closed or the computer
sleeps. In a session, automations run on the host.

## Assistant

Open the assistant from the button at the right of the status bar, or with
Mod+J. Set it up in **Settings › Assistant**.

Connect a provider with an API key. OpenAI can also run on a ChatGPT plan
through the Codex app-server when Codex is installed on this computer.
LumaCast starts Codex without its shell, file and web tools and without the
person's own Codex setup, so it can only use LumaCast's actions. See
[codex-lockdown.ts](main/agent/provider-apps/codex-lockdown.ts).

Each action is set to **Allow**, **Ask** or **Block**, separately for the chat
and for other apps. A changed rule applies from the next action, also in a
reply that is already running. **Always Allow** in a request changes the rule.
If the configuration file is damaged, every action is blocked until you
choose permissions again.

Other apps on this computer can use LumaCast's actions over MCP. This is off
until you turn it on. **Copy Instruction** copies text to paste into the other
app. All apps share one key, and resetting it disconnects them. An action set
to Ask is approved in the app that asked for it. An app that can't ask is
refused.

If the assistant can't confirm delivery, refresh the conversation before
restoring the draft. Restoring a draft leaves it unsent.

The assistant looks at what it makes: slides, overlays, themes, stage layouts,
media and the live output. That needs a model that can see pictures, so the
chat only offers those. The live picture is drawn from what LumaCast sends out
and can't show whether a projector works.

Slide review accepts up to 256 slides per contact sheet. Slide images and
contact sheets are limited to 8192 pixels per axis and 16,777,216 pixels
in total. Split large requests into smaller groups.

## Sessions

Several operators can run one show from their own computers on the same local
network. Open **Session** in the title bar, after the outputs. One person starts
the session. The others pick it from the list and ask to join, or the host
invites them by the name or ID in their **Settings › Account**. They can be
found once they have opened Session or Account on that computer.

Show, Stream and Automation each have one operator. Everyone can browse,
prepare and edit. The host gives and takes controls beside each name, and
answers what others ask for with **Request**.

Guests work on the host's project and media. Their own library is untouched and
comes back when they leave. Displays and NDI outputs stay each computer's own.

If the host drops out, another operator takes over with the show still on. A
stream or recording on the lost computer does not carry on. Leaving as the host
ends the session for everyone.

Sometimes a computer says it is hosting but lets nobody back in. After about 20
seconds, **Session** offers **Continue Without** that person. The session then
carries on without changes that only they made. If they come back, their version
is not lost: they join the new host and can save a copy after they leave, or it
is in their own library if they started the session. While nobody has joined the new
host, whoever started the session goes on hosting separately, and so does a
computer with LumaCast 0.6.2 or earlier.

Media is not encrypted between computers, so use a network you trust. The
system may ask to allow local network access the first time.

`npm run build:cast && npx playwright test tests/apps/cast/e2e/sessions.spec.ts`
runs two copies with separate profiles.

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

Create or edit a YouTube stream or Zoom meeting from its channel's More
menu. A new one starts with the settings of the last one, a week later.
While a stream is live, YouTube fixes its start time, latency and auto
start. People who connected Zoom before editing was added reconnect once.

Going live takes YouTube about ten seconds: it has to receive video before it
starts a stream. If the connection drops, the stream stays open and LumaCast
reconnects for up to five minutes. End stops it for good.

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
senders, check **Settings → Observability → Outputs** for audio queue
drops. **Events** there lists what streams, recordings, automations and
the rest of Cast did, and **Logs** has the session log files.

Stream mode starts its host on first use and stores its data under
`<userData>/stream`. See [recording recovery](../stream/README.md#recording-recovery). Packaging needs the verified Stream resources described in
[release setup](../../docs/release-setup.md).

The notification about a saved recording or replay shows it in its folder, and
opens it in Recast when version 0.1.4 or later is installed on this computer.
The recording itself is never changed.

If Program audio becomes unavailable in Stream, the picture stays live
and Cast retries the audio connection every five seconds. If the audio
device closes, reload Cast to reconnect media that was already playing.

See [keyboard shortcuts](../../docs/keyboard-shortcuts.md) and the
[architecture map](../../docs/ARCHITECTURE.md) for shared boundaries.
