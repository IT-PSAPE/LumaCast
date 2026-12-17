# @lumacast/automation

The automation domain: Cues, Automations, Trigger Bindings and Playback Schedules, plus the deterministic runtime that executes them. Headless: the React provider in `apps/cast` supplies real ports (clock, output actions, persistence).

## Public API (`src/index.ts`)

| Module | Purpose |
| --- | --- |
| `model` | Entities and payload shapes: `Cue`, `CuePayload`, `Automation` (a tree of `AutomationStep`s: cue, wait, parallel, decision), `TimeCondition`, scope (`global`/`item`/`slide`), lifecycle actions, trigger types. |
| `steps` | Pure tree helpers (insert, update, remove, copy, walk) and `stepsFromLegacyCues`, which turns pre-ADR-0149 delays into waits. |
| `time-condition` | `matchesTime` (local time of day) and the label for a decision path. |
| `describe-cue` | Human-readable labels for a cue payload, used by the automation editor. |
| `events` | The trigger event contract fired by the renderer. |
| `runtime` | Automation run bookkeeping: walks the step tree (a wait pauses only its own list, a parallel starts all branches and waits for every one, a decision reads the clock when reached and follows one path), cancel, revert (static per-cue inverse map, ADR-0001), scope-exit sweeps, looping and trigger firing. An `abort` cue failure stops every branch. |
| `run-view` | `AutomationProgressEvent`s the runtime sends to its optional `onProgress` port, and `reduceRunView`, a pure fold into the latest state of one run. |
| `playback-schedules`, `schedule-runtime` | `PlaybackSchedule` (slide-timing and audio-sync, ADR-0024) and the clock-driven activation decisions. |

```ts
import { describeCue } from '@lumacast/automation';

const label = describeCue(cue, context); // context resolves referenced ids to names
```

## Invariants

- The runtime is pure and injectable: it takes ports and a monotonic clock and never reads wall time or touches storage, so every run is reproducible in tests with fake timers.
- An Automation is the only scope and lifecycle unit; there is no Cue Group (ADR-0001, `CONTEXT.md` glossary).
- Revert replays inverses only for cues a run actually executed, in the reverse of the order they were first applied, across all branches.
- Progress is reported, never stored: the runtime keeps no run history, and a progress port that throws cannot break a run.

## Depends on / used by

Depends on `@lumacast/composition` and `@lumacast/kernel`. Used by `apps/cast`, `@lumacast/protocol` (payload codecs) and `@lumacast/persistence-sqlite` (automation tables).

Tests: `tests/packages/automation/`.
