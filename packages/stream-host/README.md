# @lumacast/stream-host

Electron main-process services for LumaCast's Stream mode.
Owns IPC validation, capture, project storage, recording, streaming, native
helpers and packaging scripts.

## Host lifecycle

Create the host with explicit resource and data paths. Call `start()` before
using its services. The app owns its menu and quit behavior. It coordinates
`confirmQuit()` and `flush()` with its own shutdown and uses separate NDI and
presentation worker bundle names.

## Native resources

Preparation scripts live in `script/`; Cast invokes them from its workspace.
FFmpeg release builds require LGPL compliance and corresponding source.
See [FFmpeg notices](third-party/ffmpeg/NOTICE.md) and
[release setup](../../docs/release-setup.md). Other notices are in
`third-party/`.

Zoom requires `ZOOM_MEETING_SDK_ROOT` and the platform SDK toolchain. See
the [Zoom addon guide](native/zoom/README.md) for SDK setup.

Development may use a GPL FFmpeg build, which must not be redistributed. Run
`npm run prepare:media-engine --workspace apps/cast -- --development`, then
start Cast with `LUMACAST_STREAM_DEVELOPMENT_ENGINE=1`. macOS packaging needs a
static LGPL FFmpeg with SRT, RIST and VideoToolbox support supplied through
`LUMACAST_MEDIA_ENGINE`.

## Provider setup

Set `LUMACAST_GOOGLE_CLIENT_ID` for YouTube and
`LUMACAST_ZOOM_PUBLIC_CLIENT_ID` for Zoom. Ship only these public IDs. If
Google requires a client secret, put `LUMACAST_GOOGLE_CLIENT_SECRET` in the
ignored root `.env.local` for local sign-in and refresh. `.env.example` lists
every name.

## Recording recovery

After an unexpected exit, reopen the app with the same local profile and
recording folder. Recovery offers nonempty tracks once the app can confirm the
recorder has stopped.

Keep a separate local profile on each machine. Sharing or cloning a profile
between machines using the same recording folder can make a live track look
abandoned. A reused process ID can delay recovery. Recording still works if
the local profile cannot save its ID atomically, but those tracks cannot be
identified automatically after a crash.

Once an export fails and closes its files, any profile can recover them from
the recording folder. Older unmarked temporary tracks stay untouched.
