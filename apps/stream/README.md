# LumaStream

Live production with scenes, capture, audio mixing, recording and streaming.
The reusable studio also runs inside LumaCast.

## Develop

Run from the repository root.

```sh
npm run dev:stream
npm run typecheck --workspace apps/stream
npm run ci -- --app stream --only unit
npm run ci -- --app stream --e2e
```

The launch check needs a display. On Linux, run it with `xvfb-run -a`.

Set `LUMASTREAM_DATA_DIR` for an isolated workspace. Recording destinations
are separate. Set recording preferences in the isolated workspace if recordings
must stay out of the system Videos folder.

## Recording recovery

After an unexpected exit, reopen the app that made the recording with the
same local profile and recording folder. Recovery offers nonempty tracks
once the app can confirm the recorder has stopped. Stream and Cast keep
separate profile IDs, even when they share a recording folder.

Keep a separate local profile on each machine. Sharing or cloning a profile
between machines using the same recording folder can make a live track look
abandoned. A reused process ID can delay recovery. Recording still works if
the local profile cannot save its ID atomically, but those tracks cannot be
identified automatically after a crash.

Once an export fails and closes its files, either app can recover them from
the recording folder. Older unmarked temporary tracks stay untouched.

Recording and encoding choices apply on the next start. In Studio mode,
changes to canvas size or frame rate take effect on Transition.

## Provider setup

Set `LUMASTREAM_GOOGLE_CLIENT_ID` for YouTube and
`LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID` for Zoom. If Google requires a client secret, put
`LUMASTREAM_GOOGLE_CLIENT_SECRET` in the ignored root `.env.local` for local sign-in and refresh.
For local Zoom token exchange,
keep `LUMASTREAM_ZOOM_CLIENT_ID` and `LUMASTREAM_ZOOM_CLIENT_SECRET` in
ignored `.env.local`. Ship only the public client ID. Use the
[Zoom addon guide](../../packages/stream-host/native/zoom/README.md) for SDK setup.

Zoom output requests a spotlight for the Production Studio feed when it
goes live. The Zoom dock shows a warning if the spotlight is unavailable.
The output continues sending while waiting for more participants.

## Package

Windows preparation downloads the pinned FFmpeg build. macOS packaging requires
a static LGPL FFmpeg with SRT, RIST and VideoToolbox support supplied through
`LUMASTREAM_MEDIA_ENGINE`. The audio helper needs .NET on Windows or Xcode
Command Line Tools on macOS.

Zoom packaging requires the extracted Meeting SDK in `ZOOM_MEETING_SDK_ROOT`
and the public client ID in `LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID`. For a local
unpacked build without Zoom, run

```sh
npm run pack --workspace apps/stream -- --without-zoom
```

Normal packaging includes Zoom on supported platforms. NDI needs the native addon
and an installed NDI runtime.

## Redistribution

Development may use a GPL FFmpeg build, which must not be redistributed.
Release builds require an approved LGPL build and corresponding source and build
materials. See the [FFmpeg notice](../../packages/stream-host/third-party/ffmpeg/NOTICE.md)
and [release setup](../../docs/release-setup.md). Zoom SDK redistribution also
requires the applicable SDK notices.

Stream's renderer and host live in `@lumacast/stream-studio` and
`@lumacast/stream-host`. The process-neutral contract is in
`@lumacast/stream-model`.
