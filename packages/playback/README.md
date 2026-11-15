# @lumacast/playback

Pure playback decisions for the live output: what to show, clear, advance, activate or keep resident. No React, timers or I/O; the renderer providers own state and call these functions.

## Public API (`src/index.ts`)

| Module | Exports |
| --- | --- |
| `overlay-playback` | Overlay playback state machine: `activateOverlayPlayback`, `advanceOverlayPlayback`, `clearOverlayPlayback`, `clearAllOverlayPlayback`, `collapseOverlayPlaybackToSingle`, `getNextOverlayPlaybackDelay`, `getOverlayRenderLayers`, `normalizeOverlayAnimation`. |
| `playlist-navigation` | `resolveAdjacentAssetAllowingUnset`, `resolveAdjacentAssetRequiringCurrent`: next/previous media asset in a list. |
| `layer-transitions` | `resolveLayerClearPlan`, `resolveMediaLayerTarget`: what each presentation layer (`media`, `video`, `content`, `overlay`) does on a take or clear. |
| `media-residency` | `resolveMediaResidencyPlan`: which slides' media to keep warm, by tier, given the current slide and neighbours. |
| `media-activation` | `decideMediaActivation`: whether to preserve, pause, play or restart a media element as it enters or leaves an active output. |

```ts
import { advanceOverlayPlayback, getNextOverlayPlaybackDelay } from '@lumacast/playback';

const next = advanceOverlayPlayback(entries, overlaysById, now);
const delayMs = getNextOverlayPlaybackDelay(next, overlaysById, now);
```

```ts
import { decideMediaActivation } from '@lumacast/playback';

const decision = decideMediaActivation({
  wasActive: false,
  active: true,
  restartOnEntry: false,
  playOnEntry: true,
  ended: false,
});
```

## Invariants

- Functions take state in and return new state or a plan out. Time (`now`) is passed in, never read from the clock.

## Depends on / used by

Depends on `@lumacast/composition` and `@lumacast/kernel`. Used by `apps/cast` (output, overlay and media providers).

Tests: `tests/packages/playback/`.
