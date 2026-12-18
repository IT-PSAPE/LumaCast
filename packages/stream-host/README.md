# @lumacast/stream-host

Electron main-process services for Stream and Cast's embedded Stream mode.
Owns IPC validation, capture, project storage, recording, streaming, native
helpers and packaging scripts.

## Host lifecycle

Create the host with explicit resource and data paths. Call `start()` before
using its services. The standalone app owns its menu and quit behavior.
An embedded app coordinates `confirmQuit()` and `flush()` with its own shutdown
and uses separate NDI and presentation worker bundle names.

## Native resources

Preparation scripts live in `script/`; the apps invoke them from their workspace.
FFmpeg release builds require LGPL compliance and corresponding source.
See [FFmpeg notices](third-party/ffmpeg/NOTICE.md) and
[release setup](../../docs/release-setup.md). Other notices are in
`third-party/`.

Zoom requires `ZOOM_MEETING_SDK_ROOT` and the platform SDK toolchain. See
[Stream setup](../../apps/stream/README.md) for local packaging.
