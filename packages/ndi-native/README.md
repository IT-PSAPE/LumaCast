# @lumacast/ndi-native

Native Node-API bridge for sending renderer paint frames and receiving NDI sources.

## Build

From repository root:

```bash
npm run build:ndi-native
```

`npm install` no longer auto-builds this addon. The main app can install and run without it, and NDI stays disabled until you build the addon explicitly.

## Tests

From the repository root, run `npm run test:ndi-native` to build the addon and check its input validation and buffer boundaries. These checks do not require the NDI runtime.

On macOS and Linux, the same command also compiles a temporary synthetic runtime with the local C++ compiler and checks video and planar audio round trips. The synthetic test runs without network access and is skipped on Windows.

On macOS, `npm --prefix packages/ndi-native run test:gpu-texture` checks cross-process IOSurface transfer and, when a Metal device is available, UYVY/UYVA conversion. This requires the Xcode command-line tools.

## Runtime requirements

- NDI runtime/library must be installed on the host machine.
- Optional override env vars:
  - `CAST_NDI_RUNTIME_PATH`: absolute path to NDI dynamic library file.
  - `NDI_RUNTIME_DIR`: directory containing NDI dynamic library.

Typical library names searched:

- macOS: `libndi.dylib`
- Windows: `Processing.NDI.Lib.x64.dll`
- Linux: `libndi.so.6`, `libndi.so`

## Windows toolchain

- Use Visual Studio / Build Tools 2026 with the `Desktop development with C++` workload when building on current Windows machines.
- The package now uses `node-gyp` 12.1+, which is the first line with Visual Studio 2026 support.

## API

- `initializeSender({ senderName, width, height, withAlpha, frameRateN?, frameRateD? })`
- `sendBgraFrame(senderName, frame, width, height, stride)`
- `sendRgbaFrameAsync(senderName, frame, width, height, format?)` copies the input and converts and sends it on a native worker. `format` is `'RGBA'` or `'BGRA'`. It rejects a second asynchronous submission while the sender is busy.
- `getSenderConnections(senderName, timeoutMs?)`
- `destroySender(senderName?)`
- `discoverSources(timeoutMs?)`
- `createReceiver({ name, urlAddress? }, { includeAudio?, receiverName?, videoFormat? })`
- `receiveFrame(receiverId, timeoutMs?)`
- `destroyReceiver(receiverId)`

- `sendBgraFrame` accepts BGRA bitmap order.
- `sendRgbaFrame` accepts RGBA bitmap order and sends RGBA or RGBX frames so the renderer's byte layout stays intact.
- When alpha is disabled, the bridge normalizes the fourth byte to opaque `255` before NDI send.
- When the installed NDI runtime exposes `NDIlib_send_send_video_async_v2`, frame submission uses the async send path with the addon's ping-pong buffers and falls back to synchronous send otherwise.
- Audio frames enter a bounded FIFO per sender and are submitted from a dedicated native thread. If the native sender stalls and the queue fills, the oldest frames are dropped and counted by `getDroppedAudioFrames`. Web Audio supplies the sample clock while NDI synthesizes A/V timecodes. Native audio and video clocking remain disabled.
- Video conversion and submission are serialized per sender. Other senders, audio enqueue and connection polling can continue during an asynchronous video send. Teardown waits for active video work.
- Sender frame rate defaults to `30000/1001`; Stream can provide a positive rational rate from 1 to 120 fps for program output. Both rate fields must be supplied together.
- Discovery and receive calls run on Node-API workers. Receive waits are capped at 100 ms, copied video is limited to 8,294,400 pixels, and planar FLTP audio is copied into a `Float32Array`.
- Received video is tightly packed BGRA by default. With `videoFormat: 'I422'`, a source without alpha arrives as limited-range 4:2:2 planes instead, which is what NDI decodes to and half the bytes; a source with alpha still arrives as BGRA. Each frame names its `format`.
- `createReceiver` receives at full bandwidth by default. `bandwidth: 'lowest'` asks the sender for its small picture instead.
- Discovery collects source announcements for the requested time budget (up to 5 seconds); `0` requests an immediate snapshot. It does not stop on the first source update.
- Source discovery and receiver creation require the corresponding optional functions in the installed NDI runtime; `getRuntimeInfo().receive` reports whether the core receive symbols are available.
