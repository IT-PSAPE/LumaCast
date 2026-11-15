# ADR-0143: Cast playback sessions for authored video

## Status

Accepted.

## Date

2026-11-15

## Context

Taking a new slide mounts a new canvas node for each of its authored videos.
If adjacent slides use the same media, the new node starts another decoder at
the beginning. Changing the Program panel layout can also remount its canvas.

## Decision

- Keep the Program decoder above the workbench views. Match adjacent taken
  slides by render-time video URL and occurrence in back-to-front paint order.
  For managed files, that URL is the main-process capability reused for the
  same `(video, stored source)` during the Cast session; project recovery
  revokes it and a new grant starts a new decoder session. Neither the alias
  nor the decoder key is persisted.
  Track backgrounds separately from elements. Include nested visible elements
  through visible groups. Release the decoder when its occurrence leaves
  Program, so a subsequent take starts fresh.
- Treat autoplay as an entry setting. Continued occurrences retain playing,
  paused, or ended state and accept the current slide's mute, loop, and rate.
  Retain the Program video's media element on the shared Web Audio capture bus.
  Gate local speakers through an independent per-element monitor gain when
  Program is hidden; keep native element muting until that route is ready so
  async setup cannot leak hidden audio. If capture setup is unsupported, the
  visible Program keeps its local speaker path. Monitor uses its own preview.
- Keep a separate muted session in the offscreen NDI Audience renderer, which
  owns its own DOM media elements. Existing dedicated layer video continues
  to use its transport and clock snapshots. Slide still captures use isolated
  paused decoders. The offscreen authored-video clone is never registered on
  the audio bus.
- Share playback activation policy through `@lumacast/playback`. Cast and
  Stream each own decoder, audio, and rendering state in their adapters.

## Consequences

- Slides can change crop, geometry, and other presentation settings while
  displaying the same decoded video timeline. Adjacent slides with repeated
  copies of one source have independent decoders ordered by their paint order.
- A committed Program clip can keep decoding while the operator edits or
  changes panel layout. Same-source takes keep its decoder and audio route.
  Cast mutes local audio while Program is hidden while the captured audio
  continues to Audience.
- The authored Audience video keeps its own clock. Starting or recreating an
  Audience renderer starts the currently active authored scene at entry.
  Its muted video clone has no playhead-sync handshake with the Program audio
  source; if Audience capture starts after a clip is already in flight, audio
  and video can begin at different offsets until the next scene entry.
