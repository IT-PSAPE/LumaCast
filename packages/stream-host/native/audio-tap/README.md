# Stream macOS audio tap helper

Stream captures application and system audio with Core Audio process taps.
With Xcode Command Line Tools installed, build the universal helper from the
repository root.

```sh
npm run prepare:application-audio --workspace apps/stream
```

## Contract

- `lumastream-audio-tap list` writes a JSON array of `{ "pid", "name", "path" }`
  entries for running applications (regular and menu-bar apps) to stdout.
- `lumastream-audio-tap capture --pid <pid> --path <expected-executable-path>`
  writes raw interleaved stereo float32 little-endian PCM at 48 kHz to stdout.
  The helper checks that the process still runs the executable returned by
  `list`, taps the process and all of its live descendants (so browser and
  game audio services are included), and re-reads that process tree every
  second so late-starting helpers are picked up.
- `lumastream-audio-tap capture --system` writes the whole system output mix in
  the same format, excluding LumaStream's own processes so monitored program
  audio is not captured twice.
- Capture ends when stdin reaches EOF or, for `--pid`, when the tapped process
  exits. Diagnostics go to stderr.
- Output preserves every PCM byte in order while capture is healthy. The capture
  callback never waits for stdout: a worker writes from a fixed 250 ms queue
  (96,000 bytes at the output format), including partially written blocks.
  Kernel pipe buffering is separate. A full queue or 250 ms without write
  progress while PCM is pending stops capture with exit code 1 and a diagnostic;
  restart the audio source to recover. Explicit stop aborts pending PCM, and a
  closed stdout reader is a clean exit. No audio blocks are silently dropped.

## Requirements

Process taps exist on macOS 14.2 and newer; older systems can list
applications but capture exits with code 3 and a version diagnostic. The first
capture prompts for the "System Audio Recording Only" privacy permission,
which the user can later change under System Settings › Privacy & Security ›
Screen & System Audio Recording. A refused tap exits with code 4.
