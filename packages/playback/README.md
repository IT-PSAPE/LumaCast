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
| `media-clock` | `projectMediaClockTime` and `shouldSeekMediaClock`: bounded, headless media-time projection and direct or loop-phase seek decisions. |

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
- Media clocks use structural values only. Projection accepts media time from 0 through 1e9 seconds, rates from 0.0625 through 16, and finite nonnegative observation/receive times through `Number.MAX_SAFE_INTEGER`; malformed samples return `null`. Unknown duration remains supported, while known loops project through their duration.

## Depends on / used by

Has no runtime or workspace dependencies. Overlay functions accept the small structural `OverlayPlaybackInput` contract and preserve a consumer's concrete overlay type in `OverlayRenderLayer<TOverlay>`. Used by `apps/cast` (output, overlay and media providers).

Tests: `tests/packages/playback/`.

## Portable package check

Run `npm run verify:portable --workspace @lumacast/playback` to compile JavaScript and declarations, pack a temporary npm artifact, install it offline into an isolated consumer, and verify its Node ESM runtime and strict TypeScript NodeNext types. The check removes its temporary files when it finishes and does not publish the package.

To keep the verified tarball, append `-- --pack-destination <directory>`. Install the resulting `.tgz` from the destination directory with `npm install /path/to/lumacast-playback-0.1.0.tgz` in the consuming application.
