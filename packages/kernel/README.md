# @lumacast/kernel

The base of the package graph. It depends on nothing (no Electron, React, Node built-ins or app code) and every other package may depend on it.

## Public API (`src/index.ts`)

| Export | Purpose |
| --- | --- |
| `Id`, `createId()` | String id alias and its generator (`crypto.randomUUID()`). Every persisted entity mints ids here. |
| `nowIso()` | ISO-8601 timestamp for `createdAt`/`updatedAt` columns. |
| Window-chrome constants | `TITLE_BAR_HEIGHT`, `TRAFFIC_LIGHT_*` and the title-bar inset constants shared by main (`@lumacast/desktop`) and renderer title bars. |

```ts
import { createId, nowIso, type Id } from '@lumacast/kernel';

const id: Id = createId();
const createdAt = nowIso();
```

## Invariants

- Stays dependency-free. New code goes here only when it has no better owner and would otherwise force a package to depend on `composition` just for an id or timestamp.
- `createId` and `nowIso` are the only sources of ids and timestamps in domain code, which is what lets `persistence-sqlite`'s `withDeterministicRuntime` make fixtures reproducible.

## Used by

Every app (`cast`, `chord`, `cloud`, `flux`, `soundboard`, `stream`) and most packages (`automation`, `canvas`, `composition`, `desktop`, `persistence-sqlite`, `playback`, `protocol`, `ui`).

Tests: `tests/packages/kernel/`.
