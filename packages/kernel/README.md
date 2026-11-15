# @lumacast/kernel

The base of the package graph. It depends on nothing (no Electron, React, Node built-ins or app code) and every other package may depend on it.

## Public API (`src/index.ts`)

| Export | Purpose |
| --- | --- |
| `Id`, `createId()` | String id alias and its generator (`crypto.randomUUID()`). Every persisted entity mints ids here. |
| `nowIso()` | ISO-8601 timestamp for `createdAt`/`updatedAt` columns. |
| `formatBytes(bytes)` | Pure formatter using binary units (`B` through `TB`), whole bytes and one decimal for larger units. |
| Window-chrome constants | `TITLE_BAR_HEIGHT`, `TRAFFIC_LIGHT_*` and the title-bar inset constants shared by main (`@lumacast/desktop`) and renderer title bars. |

```ts
import { createId, nowIso, type Id } from '@lumacast/kernel';

const id: Id = createId();
const createdAt = nowIso();
```

```ts
import { formatBytes } from '@lumacast/kernel';

formatBytes(1536); // '1.5 KB'
```

## Invariants

- Stays dependency-free. Include primitives that are shared across app and package boundaries.
- `createId` and `nowIso` are the only sources of ids and timestamps in domain code, which is what lets `persistence-sqlite`'s `withDeterministicRuntime` make fixtures reproducible.
- Common formats define the numeric unit. Callers provide context-specific labels such as transfer rates.

## Used by

Every app (`cast`, `chord`, `cloud`, `flux`, `soundboard`, `stream`) and most packages (`automation`, `canvas`, `composition`, `desktop`, `persistence-sqlite`, `playback`, `protocol`, `ui`).

Tests: `tests/packages/kernel/`.
