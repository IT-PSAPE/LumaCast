# ADR-0133: Stream pipeline health, data-loss signalling, and recording recovery

## Status

Accepted. Extends ADR-0125 (live safety).

## Date

2026-11-12

## Context

The encode path is renderer `MediaRecorder` -> one IPC call per chunk -> main
`StreamOutput` -> FFmpeg stdin. A stalled renderer (GC pause, a heavy canvas
filter, a slow IPC consumer) starves the ingest, and nothing measured it. When
a long outage filled the 64 MB reconnect recovery buffer the backlog was
discarded silently, so an operator could believe a broadcast was complete.
A recording that failed to finalize left hidden `.lumastream-recovery-*.webm`
files that were never surfaced. No end-to-end smoke ran without capture
hardware, so none ran in CI.

## Decision

- **Pipeline health monitor.** `ChunkHealthMonitor` (renderer, pure, clock
  injected) records chunk spacing (last/max interval, smoothed jitter against
  the 1 s timeslice), IPC queue depth (chunks accepted but not yet written),
  write latency, and stalls. A gap of 3 s or more is a stall; 3 or more queued
  writes is backpressure. `useStreamHealth` polls once a second, logs the start
  of each episode once, and publishes snapshots. The status bar shows an amber
  item while stalled or backed up and carries the full figures on the LIVE
  item's tooltip. The thresholds are defaults, not a promised budget: they say
  "the encoder is late", not "the machine is too slow".
- **Data loss is sticky and visible.** When the recovery buffer overflows,
  `StreamOutput` sets `dataLost`, logs the discarded byte count, and adds
  `dataLoss: true` to every later status for that output until it stops. The
  title bar shows an amber VIDEO LOST chip, the Controls dock shows "Some video
  was lost while reconnecting", and assistive tech is told once.
- **Orphaned recordings are offered, never deleted silently.** On launch the
  renderer lists `.lumastream-recovery-*.webm` files in the configured
  recordings folder. A dialog offers Recover (rename to a visible, non-clobbering
  `Recovered recording ...` name) or Discard (delete, with a stated warning) per
  file, or "Decide later". Names are validated against a strict pattern in main.
- **Headless smoke.** `npm run e2e:ci --workspace apps/stream` builds and runs
  one Playwright smoke with synthetic colour sources, a temp recordings folder,
  and no audio, exercising Record, Pause, Resume, Stop, the dock layout at its
  minimum width, and the saved WebM header. It needs a display (xvfb on Linux).

## Consequences

- Stalls are measured where they happen (the renderer) without moving the
  encode path; moving encode to main stays a separate, larger decision.
- Dropped video after a long outage is acknowledged to the operator, though not
  recoverable.
- Real RTMP/SRT ingest, capture devices, NDI, and the macOS audio tap remain
  hardware-bound and outside CI.
