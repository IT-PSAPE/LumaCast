# LumaStream Zoom Meeting SDK addon

This Node-API addon adapts `zoom-sdk-bridge.h` to a JavaScript singleton. It is
loaded by the Electron main process, not the renderer. The native layer accepts
only the Zoom Public Client ID; OAuth tokens, ZAK values, and client secrets are
provided at runtime and are never stored by this addon.

## Build inputs

Install `node-addon-api` and `node-gyp` in the stream workspace/toolchain, then
build for the same platform and architecture as the Electron app. Set
`ZOOM_MEETING_SDK_ROOT` to the platform SDK directory before building. On
Windows x64, point it at the extracted SDK's `x64` directory (containing `h`,
`lib/sdk.lib`, and `bin`). On macOS, point it at the extracted SDK's `ZoomSDK`
directory (containing `ZoomSDK.framework` and its companion frameworks).
Keep `OSS-LICENSE.pdf` beside the platform directory. On macOS keep the
sibling `Plugins/ZoomAudioDevice.driver` in place.

```powershell
$env:ZOOM_MEETING_SDK_ROOT = 'C:\sdk\zoom-meeting-sdk\x64'
npx node-gyp rebuild --directory packages/stream-host/native/zoom --target=44.10.2 --dist-url=https://electronjs.org/headers
```

On macOS, set the same variable to the SDK's `ZoomSDK` directory and run the
build on macOS. Use the corresponding Electron version installed by LumaStream in place of
`44.10.2` when it changes. The addon uses Node-API, but the SDK platform binary
and architecture still have to match the packaged application.

Expected output: `packages/stream-host/native/zoom/build/Release/lumastream-zoom-sdk.node`.
Keep the SDK packages outside source control. Windows needs the SDK `lib`
directory at build time and the vendor runtime DLLs from its `bin` directory at
runtime. Package those DLLs beside the app executable or in a directory added
to the process DLL search path before the addon is loaded. macOS needs the
SDK runtime in `Contents/Frameworks` and the audio driver in `Contents/PlugIns`.
The addon can load successfully while SDK authorization fails if the
frameworks are only beside the addon in Resources.
LumaStream packaging must place the `.node` file and native SDK runtime files in
an unpacked resources location so Electron can load them outside ASAR.

## JavaScript API

```js
const zoom = require('./build/Release/lumastream-zoom-sdk.node');
zoom.initialize(publicAppKey, ({ state, message }) => onZoomEvent(state, message));
zoom.startMeeting(meetingNumber, zak, zoomUserId, displayName);
zoom.startProductionStudio(width, height);
zoom.sendVideoFrame(i420Buffer, width, height);
zoom.sendAudioFrame(pcm16Buffer, sampleRate, channels);
zoom.stop();
```

After the `production-studio` event, `zoom.spotlightProductionFeed()` checks
the SDK's current Production Studio user ID and spotlight permission. It
returns `applied`, `waiting-for-video`, `waiting-for-participants`,
`no-privilege`, `limit-reached` or `failed`. The host retries video readiness
for ten seconds and checks participant eligibility every five seconds while
waiting. It stops requesting the spotlight once Zoom accepts it, so the
operator can change the meeting layout. Stopping ends Production Studio and
leaves the meeting, letting Zoom remove the departing feed's spotlight
without clearing anyone else's.

The other operations except `stop` return `{ ok, message }` from the platform bridge.
SDK events are delivered through a bounded Node-API thread-safe queue, so SDK
callback threads never invoke JavaScript directly; a full queue drops the new
status event. Video is packed I420 with even dimensions. Audio is interleaved
16-bit PCM at 32 or 48 kHz, with one or two channels.
Buffers must be nonempty and contain complete interleaved frames.

One Node-API environment owns the singleton from initialization through native
destruction. Calls from another environment fail; its cleanup cannot stop the
owner. Explicit stop and owner-environment cleanup close event delivery before
SDK teardown, reclaim queued payloads, and retain the reservation until native
destruction finishes. Ownership locks are not held across SDK calls.

The native module intentionally has no stub for unsupported platforms. Build
and load it only on Windows x64 or macOS with a matching Zoom SDK package.
