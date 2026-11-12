# ADR-0137: Chord open and recovery paths are write authority only when main vouched for them

## Status

Accepted. Narrows the write-authority rule of ADR-0124 and the recovery records of ADR-0132.

## Context

ADR-0124 says main writes a `.lumachord` file only where the user pointed a
native dialog or where a project was opened. Two renderer-reachable routes
undermined that:

- `openProject(path)` accepted any renderer-supplied path that held a valid
  project and then approved it for saving.
- `writeRecovery` stored an arbitrary `path` in the recovery record, and
  `readRecovery` approved whatever path the record named.

A compromised renderer could therefore name a path, round-trip it through one
of these calls, and gain write authority over it.

## Decision

- `openProject(path)` with a path is honoured only when main has offered it: an
  OS open-file or "open with" request, the application menu's recent entry, a
  path returned by the recent-projects channel, or a path already opened or
  chosen this session. Anything else is refused before it is read. Opening with
  no argument still shows the native dialog.
- `writeRecovery` keeps the document's `path` only if main already approved it
  (opened or chosen in a dialog this session); otherwise the record is written
  with `path: null` and restore falls back to Save As. `readRecovery` may then
  trust the stored path because only main writes it.
- The grants are in-memory and session-scoped, like media admissions.

## Consequences

- A restored crash document keeps its original save path only when the path was
  approved at write time, which is the normal case (the user opened or saved it).
- A renderer that asks to open a project from an arbitrary path now fails
  instead of silently succeeding. Every in-app route (File > Open, recents, OS
  open) is unaffected.
- Tests: `tests/apps/chord/main/ipc.test.ts`.
