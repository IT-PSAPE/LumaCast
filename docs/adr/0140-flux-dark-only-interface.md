# ADR-0140: Flux is dark-only

## Status

Accepted.

## Date

2026-11-12

## Context

Round-2 review found that Flux ignores a light colour scheme and asked whether
that is a defect or a decision. The shared `@lumacast/ui` tokens define both
themes, and `index.html` pins `data-theme="dark"`.

## Decision

Dark only is a product decision. Flux is a colour-critical photo editor: a
neutral dark surround is the convention for judging exposure, contrast and
colour, because bright chrome shifts perceived brightness and washes out
shadow detail on the canvas, histogram and filmstrip. So:

- `index.html` pins `data-theme="dark"` on the document element and the
  stylesheet pins `color-scheme: dark`; nothing reads `prefers-color-scheme`.
  The app looks the same whatever the OS requests, and
  `tests/apps/flux/renderer/theme-dark-mode.test.ts` guards the pin.
- The shared light tokens are unchanged, so supporting a light theme later is
  a pin removal plus a contrast pass over the histogram channel colours, the
  clipping overlays and the crop handles. It is deferred, not impossible.

## Consequences

- Reviewers should not expect a light variant; emulating one has no effect by
  design. Native dialogs and the OS title-bar controls still follow the OS.
