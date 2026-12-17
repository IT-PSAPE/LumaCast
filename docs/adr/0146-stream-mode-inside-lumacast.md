# ADR-0146: LumaCast hosts LumaStream's studio as its Stream mode

## Status

Accepted.

## Context

LumaCast needs scenes, sources, Preview and Program, recording, YouTube, and
Zoom beside its presentation workflow. LumaStream (ADR-0052) already has all of
them, but apps may not import apps, and a second implementation would drift.
LumaCast also runs live events: streaming must not change its NDI outputs, its
security policy, or how it starts and quits.

## Decision

Split LumaStream into three packages and build both apps on them.

- `stream-model` holds the project and IPC contracts, `createStreamApi`, and
  playlists. It has no React, Electron, or Node dependency.
- `stream-studio` holds the renderer. `StreamStudioProvider` owns the runtime;
  each app supplies its own layout around the same parts.
- `stream-host` holds the main-process services behind `createStreamHost`.
  Every path and window is injected.

LumaStream stays a separate app. LumaCast keeps its Stream data under
`<userData>/stream` and never reads LumaStream's.

The runtime in LumaCast starts the first time an operator opens Stream, not at
launch, and then runs until quit, so a stream or recording continues while the
operator works in Show. One provider-owned canvas renders Program whether or
not a monitor is on screen.

An output is a channel: YouTube, Zoom, recording, NDI, replay buffer, or a
custom server. Each starts and stops on its own, and a failure belongs to the
channel that failed. There is one channel of each kind because the stream
settings hold one account or server of each.

A Stream playlist is an ordered list of scene IDs saved in the stream project.
Scenes stay in the project when a playlist is deleted. Stream playlists are
separate from Show playlists, which hold presentations and lyrics.

## Alternatives considered

- **Open LumaStream as a second process from LumaCast.** Keeps the boundary,
  but leaves two windows, two settings screens, and two capture stacks.
- **Copy the studio into `apps/cast`.** Faster once, then two codebases to fix.
- **Start the runtime at launch.** Simpler lifetime, but opening LumaCast would
  ask for camera and microphone access and cost resources in every service.

## Consequences

LumaCast now ships the media engine, capture helpers, and the Zoom SDK, and its
main process composes Stream's permission, window, and quit rules with its own.
A change to a Stream package must be checked in both apps. LumaCast's own
picture reaches a scene as an output channel sent to Stream (ADR-0147).
