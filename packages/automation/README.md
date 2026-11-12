# @lumacast/automation

The automation domain: Cues, Macros, Trigger Bindings and Playback Schedules, plus the deterministic runtime that executes them. Headless: the React provider in `apps/cast` supplies real ports (clock, output actions, persistence).

## Public API (`src/index.ts`)

| Module | Purpose |
| --- | --- |
| `model` | Entities and payload shapes: `Cue`, `CuePayload`, `Macro`, `MacroCue` (a cue step with before/after delays), scope (`global`/`item`/`slide`), lifecycle actions, trigger types. |
| `describe-cue` | Human-readable labels for a cue payload, used by the macro editor. |
| `events` | The trigger event contract fired by the renderer. |
| `runtime` | Macro run bookkeeping: delays, cancel, revert (static per-cue inverse map, ADR-0001), scope-exit sweeps, looping and trigger firing. |
| `playback-schedules`, `schedule-runtime` | `PlaybackSchedule` (slide-timing and audio-sync, ADR-0024) and the clock-driven activation decisions. |

```ts
import { describeCue } from '@lumacast/automation';

const label = describeCue(cue, context); // context resolves referenced ids to names
```

## Invariants

- The runtime is pure and injectable: it takes ports and a monotonic clock and never reads wall time or touches storage, so every run is reproducible in tests with fake timers.
- A Macro is the only scope and lifecycle unit; there is no Cue Group (ADR-0001, `CONTEXT.md` glossary).
- Revert replays inverses only for cues a run actually executed.

## Depends on / used by

Depends on `@lumacast/composition` and `@lumacast/kernel`. Used by `apps/cast`, `@lumacast/protocol` (payload codecs) and `@lumacast/persistence-sqlite` (automation tables).

Tests: `tests/packages/automation/`.
