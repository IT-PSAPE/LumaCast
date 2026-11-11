# ADR-0131: Cast renderer path grants and crash-recovery state

## Status

Accepted

## Context

Two gaps remained at the Cast main/renderer boundary after the IPC split.

1. Bundle import, bundle export and relink replacement media took a filesystem
   path from the renderer. The paths came from dialogs in practice, but main
   did not enforce it, so a compromised renderer could read or write any path
   the process could reach.
2. After the automatic renderer reload (`renderer-recovery.ts`) the operator
   saw a fresh app with nothing live and no explanation, while NDI receivers
   had been blanked.

## Decision

- **Path grants.** `apps/cast/main/path-grants.ts` keeps a short list of recent
  paths per kind (`bundle-import`, `bundle-export`, `replacement-media`). Main
  grants a path only when it produced it: the result of its own open/save
  dialog (the extension-normalised export path), or a file the user dropped.
  `inspectImportBundle`, `finalizeImportBundle` (including relink replacement
  paths) and `exportBundle` assert the grant before touching the filesystem.
  Grants are reusable (inspect then finalize uses one pick) and bounded to 16
  per kind. A dropped file grants read kinds only, never export.
- **Dropped files.** The preload's `getPathForFile` wraps
  `webUtils.getPathForFile` (only resolves a real dropped `File`) and sends the
  path to main on a sender-checked channel. The page's main world cannot send
  that channel directly.
- **Recovery state.** The renderer reports its live output (item, playlist row,
  slide id) to main on change (`reportLiveState`, strictly decoded). When the
  recovery policy reloads the renderer, main arms a one-shot flag; the new
  renderer pulls `takeRecoveryInfo` once at boot, restores the live slide
  without firing automation triggers, and shows a non-blocking "Cast recovered
  from a display crash" banner. Reporting is held back until that check
  finishes so an empty fresh renderer cannot overwrite main's copy. NDI output
  routing is already held by main's NDI service and re-hydrated by the
  renderer, so it is not duplicated.
- These channels are cast-local (`apps/cast/main/bridge-channels.ts`, constants
  only so the sandboxed preload can import them) rather than entries in the
  shared `@lumacast/protocol` IPC map, because apps cannot edit packages
  concurrently here. Moving them into the protocol is a mechanical follow-up.

## Consequences

- A renderer-supplied path that no dialog or drop produced fails with a
  readable "choose it again" error. Flows that obtain paths from dialogs are
  unchanged.
- Restoring a live slide after a crash re-shows content on output; this is the
  intent, and the banner makes it visible and dismissible.
- Cues are not part of recovered state; only the live slide is.
