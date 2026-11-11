# ADR-0128: Flux catalog recovery, render-worker respawn, session selection, and preview tokens

## Status

Accepted

## Context

Flux wave-1 hardening changed four behaviours that future maintainers would
otherwise have to rediscover: how the render pool treats a crashed worker, where
selection state lives, how previews reach the renderer, and what happens when
`catalog.json` cannot be read.

## Decision

- Render workers are respawned after a crash or exit (backoff 100 ms doubling to
  5 s; at most 5 crashes per 30 s, then respawning stops). Only the dead
  worker's in-flight job is retried, once, then failed; queued jobs stay queued.
  The backlog is rejected only when respawning has stopped and no worker
  remains. Retrying only the job that was running keeps a poisonous image from
  looping the whole queue.
- Selection is in-memory session state in `PhotoService`, persisted debounced
  (500 ms) and flushed on `idle()` to `catalog.selection.json`. Selecting never
  clones or rewrites the catalog and adds no activity row. The MCP
  `get/set_selection` contract is unchanged; a legacy `selection` inside
  `catalog.json` is still read as a fallback, and the selection file wins when
  present.
- Previews and thumbnails are served over the `lumaflux://` scheme.
  Viewer previews are `lumaflux://preview/<token>` where the token is an
  unguessable UUID in a bounded main-process `PreviewStore` (frames, slots,
  bytes); the handler is GET-only, validates the token shape, and never uses a
  request value as a path. The scheme is registered with `corsEnabled` and the
  Viewer loads previews with `crossOrigin="anonymous"` so the histogram can read
  pixels without tainting the canvas. 1:1 renders are capped at 8192 px.
- Catalog writes keep the previous catalog as `catalog.json.bak` (copied just
  before each atomic replace). On a load failure, Flux restores a valid `.bak`,
  sets the damaged file aside as `catalog.json.damaged-<timestamp>` (never
  deleted) and tells the user. With no usable backup, the host asks the user to
  "Start fresh" (both files set aside, empty catalog) or quit, leaving the
  damaged files untouched. Mirrors the soundboard library recovery.

## Consequences

A crash costs at most one retried job. Selection churn cannot write the catalog.
Preview URLs are short-lived and not enumerable. The restore point is one save
old, so the most recent edit may be lost on recovery; the notice says so.
`corsEnabled` behaviour is pinned by unit tests on the registration contract
(jsdom cannot exercise it); a live check in the packaged app is still advisable.
