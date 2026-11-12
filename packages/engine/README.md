# @lumacast/engine

The authoritative NDI output runtime and its diagnostics, configuration persistence and system metrics. It runs in the NDI utility-process host and in the main process; it never touches renderer code.

## Public API (`src/index.ts`)

| Export | Purpose |
| --- | --- |
| `NdiService` | Owns senders per output (`audience`, `stage`), receives video and audio frames, records pipeline diagnostics and drop reasons, and runs the blackout burst on disable and shutdown. |
| `NoopNdiService` | Same `NdiServiceLike` surface for platforms or sessions without the native module. |
| `NdiServiceLike`, `NdiHostCommand`, `NdiHostEvent`, `BlackoutFlushOptions` | The service contract and the wire protocol between main and the NDI host process. The architecture checker restricts the raw command/event names to `apps/cast/main/ndi` and this package. |
| `defaultNdiModuleLoader`, `NdiNativeModule` | Loads `@lumacast/ndi-native`; injectable for tests. |
| `NdiConfigStore` | Persists per-output configuration. |
| `sampleSystemMetrics` | CPU and memory sampling for the observability panel. |

```ts
import { NdiService } from '@lumacast/engine';

service.setOutputEnabled('audience', true);
// Shutdown: bounded blackout, then destroy.
await service.flushBlackoutAndDestroyAsync('audience');
```

## Invariants

- Blackout is bounded: `totalBudgetMs` caps the burst so a stuck native call cannot hold up exit. `flushBlackoutAndDestroy` is synchronous and sleeps between frames with `Atomics.wait` (no CPU spin) because shutdown paths cannot rely on timers; `flushBlackoutAndDestroyAsync` yields to the event loop instead and stops if the service is destroyed mid-burst.
- `destroy()` is idempotent and tracks and clears every timer.
- Frame sizes are validated against caps before they reach the native sender.
- Diagnostics snapshots are deep-cloned, so callers cannot mutate live counters.

## Depends on / used by

Depends on `@lumacast/protocol` (NDI observability shapes). Used by `apps/cast` main (service, proxy, utility host).

Tests: `tests/packages/engine/`; native behaviour is covered by `packages/ndi-native` tests and `npm run test:ndi-*`.
