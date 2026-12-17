# ADR-0150: Stream recording shutdown and WebM continuity

## Status

Implemented. Updates the media retention decisions in ADR-0054, ADR-0098, ADR-0125 and ADR-0133.

## Context

Cast keeps Stream running while the operator works in Show. The renderer owns
the recorders, and main owns the files and encoders. Closing the files first
loses any data the recorders emit on Stop. A WebM timeslice can also split a
packet or depend on a frame in an earlier timeslice.

## Decision

On ordinary close or reload, confirm live outputs, commit settings, save the
project, then stop recorders and await the final writes and pending replay
saves. Only then acknowledge the renderer flush. A failed settings or project
write leaves the recorders running. A failed export retains source tracks and
reports recovery filenames. A system shutdown can interrupt conversion and
keep the tracks for recovery.

A progressing export can outlast the renderer response deadline. Main offers
cancellation and watches for encoder progress. Cancelling an export leaves
unrelated open recording sessions alone.

For replay, retain complete WebM packets for each recorded track, choose a video
keyframe near the requested start, and rebase timestamps for that clip. Unsupported
formats fail the replay. For a live reconnect, create a fresh recorder for each
replacement encoder. The host and renderer both discard stale generations.

## Consequences

Replay can include a little extra video before the requested start. A reconnect
can lose media during the outage and reports that loss. Replaying the initial
blob followed by arbitrary later blobs could splice partial packets, leave
timestamp gaps or reuse stale decoder references. Retaining the entire recording
would make memory use grow with show length.
