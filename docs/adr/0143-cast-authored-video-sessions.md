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
  owns its own DOM media elements. For each visible authored source occurrence,
  the scene snapshot can carry the loaded Program element's playhead, playing
  and ended state, loop, playback rate, and a `Date.now()` observation time.
  Audience extrapolates a playing sample to its receive time, then seeds a new
  decoder before first play. A matching sample arriving while its media is
  still loading can still seed it before activation. Existing dedicated layer
  video continues to use its own transport and clock snapshots. Slide still
  captures use isolated paused decoders. The offscreen authored-video clone is
  never registered on the audio bus.
- Refresh authored clocks through the existing scene snapshot on Program owner
  availability and sparse media events (`play`, `pause`, `ended`, `seeked`, and
  `ratechange`); do not add a `timeupdate` poll. Pause and explicit seek events
  can re-anchor an active Audience copy. Current loop and rate settings are
  included in every snapshot. Stage remains independent of this Audience
  clock. Playing samples use an 80 ms seek tolerance, compared by shortest
  circular phase for loops with known duration; this prevents a native loop
  wrap from appearing as a full-duration offset. Paused samples use a 1 ms
  direct-time tolerance.
- Keep projection and seek-distance math as structural, headless functions in
  `@lumacast/playback`. Cast supplies the receiver time and media duration,
  applies returned seeks, and retains ownership of source identity, decoder
  lifetime, and NDI routing. The dedicated layer-video adapter omits loop-phase
  comparison and keeps direct media-time distance.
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
- The authored Audience video keeps its own decoder and clock after its initial
  seed. Cached playing samples can be extrapolated when the Audience renderer
  is recreated. Active same-source sessions are not periodically re-anchored
  and ordinary same-source takes do not seek them. If no loaded Program owner
  can supply a clock before Audience first play, the clone follows authored
  autoplay from its natural entry point. When the first matching sample arrives
  later, it can correct that element once; subsequent ordinary snapshots do not
  seek it. Independent decoder drift can accrue between sparse state changes,
  so this is a start/recovery handshake rather than a continuous A/V lock.
