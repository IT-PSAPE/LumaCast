# ADR-0125: Stream live-safety defaults and versioned persistence

## Status

Accepted

## Context

An operator on air depends on Stream not ending a broadcast by accident, not
giving up on a recoverable outage, and not leaking credentials. Review found
four gaps: closing the window or quitting killed live outputs without asking,
output reconnects stopped after a fixed number of attempts, a stream key could
be written to disk as plain text when the OS had no secure storage, and
persisted documents had no format version to migrate from.

## Decision

**Live-quit confirmation.** `live-quit-policy.ts` is a pure policy over active
stream outputs and recordings. When either is active, window close and
application quit show a `Stop and quit` / `Cancel` prompt whose default is
Cancel. A dialog failure keeps the broadcast running. `shutdown-coordinator.ts`
owns the ordered sequence confirm, flush project, tear down outputs, kill child
processes, quit, and runs the full sequence from `will-quit` if `before-quit`
was skipped. SIGINT, SIGTERM, SIGHUP and session end skip the prompt because
nobody can answer it; they run the same teardown. A process `exit` hook is a
last-resort kill of FFmpeg children so none outlive the app.

**Unlimited reconnect.** A dropped RTMP/RTMPS/SRT/RIST output retries until the
operator stops it, using `reconnect-policy.ts`: exponential backoff capped at
15 s with 25% jitter. Status events carry `reconnectAttempt`, `nextRetryMs` and a
message so the title-bar indicator shows RECONNECTING with the retry delay.
When the in-memory recovery buffer fills during a long outage the stale backlog
is discarded and retrying continues; FFmpeg resynchronises at the next header
and cluster. Ending the broadcast is rejected as the worse outcome.

**Plaintext-key refusal.** Without `safeStorage` the stream key is never written
to disk. It stays in memory for the session and `saveStreamServiceSettings`
rejects with `StreamKeyNotPersistedError` after persisting the other settings.
The renderer shows that message next to the key field. Existing plain-text
files still load so upgrades do not lose a key, and are re-saved encrypted when
possible.

**Schema migration framework.** `schema-migration.ts` defines a `MigrationSet`
(`currentVersion` and `steps[n]` upgrading n to n+1). Project, collection index,
profile index and profile import documents each declare a set. Loading runs the
steps in order, backs the original up as `<file>.v<N>.bak` before any rewrite,
and rejects unversioned or newer-than-supported files with an explicit message
instead of guessing. All sets are at version 1 with no steps; the first format
change adds step 1 and bumps `currentVersion`.

## Consequences

- Quitting while live takes one extra click; unattended signals still exit.
- A permanently dead destination retries forever until stopped, so the
  indicator, not an error dialog, is the failure signal.
- Users on systems without secure storage re-enter their key each launch.
- Format changes are additive migration steps with a recoverable backup. A file
  saved by a newer build refuses to open in an older one.

## Alternatives considered

- Bounded retry count: ends a stream during an outage that would have healed.
- Plain-text key fallback: simple, but leaks the credential at rest.
- Implicit tolerant parsing instead of versions: hides data loss and prevents
  safe downgrade detection.
