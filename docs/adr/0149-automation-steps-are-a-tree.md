# ADR-0149: Macros become automations, and their steps are a tree

## Status

Accepted

## Date

2026-12-17

## Context

What the app called a macro is the thing people compose: cues, waits and
conditions, started by a trigger. People did not recognise the word.

An automation was a flat, strictly sequential list of cues. Each cue step carried a
delay before and a delay after, so "two things at once, one of them timed" could
not be authored, and nothing could depend on when the automation ran. Parallel groups
existed once (`group_index` / `step_index`) and were dropped in v17 with the note
that branching should arrive "as a real branching model, not a return to the
implicit group concept" (`docs/actions-system-for-multi-step-triggers.md`).

## Decision

### Name

Macro is now **Automation** everywhere: the interface, the code, the assistant's
actions (`automation.run`), the stored trigger target and the database, where the
`actions` table becomes `automations`. **Cue** keeps its name: one effect on the
outputs. An automation puts cues together.

The old word stays only where it describes the past: migrations up to 37, the
readers for older backups, and earlier ADRs.

### Steps

`Automation.cues` is replaced by `Automation.steps`, an ordered list of steps that can
contain further lists. There are four kinds:

```ts
type AutomationStep =
  | { id; kind: 'cue'; cueId }
  | { id; kind: 'wait'; durationMs }
  | { id; kind: 'parallel'; branches: { id; steps: AutomationStep[] }[] }
  | { id; kind: 'decision'; paths: { id; when: TimeCondition; steps: AutomationStep[] }[]; otherwise: AutomationStep[] };
```

- **Cue** applies one effect. Cues stay flyweight and shared (ADR-0001); a step
  refers to one by id.
- **Wait** pauses the list it is in, and nothing else. It replaces delay before
  and delay after.
- **Parallel** starts all its branches together and always waits for every one
  of them before the next step.
- **Decision** is checked when the run reaches it and follows exactly one path.
  Paths are tried in order, the first match wins, and Otherwise is always last.
  The only check is the local time of day: before, at or after, between (which
  may pass midnight), or at one minute.

Lists nest at most 32 deep and a wait lasts at most about 24 days, the longest a
timer can hold. Anything beyond that is rejected.

Scope, lifecycle and looping stay on the automation. A Parallel or a Decision has no
name, scope, loop or trigger of its own, so ADR-0001 still holds.

Failure keeps today's rule. A cue whose `failurePolicy` is `abort` stops the
whole run, every branch included; otherwise the run carries on. Revert undoes
applied cues in the reverse of the order they were first applied, across all
branches.

The runtime reports progress as small events through an optional port. It keeps
no history; the app folds the events into the latest run of each automation.

### Storage

The tree is stored as JSON in `automations.steps_json`, as `playback_schedules`
already does for its steps. An automation is always read and written whole, so rows
with parent pointers would add joins and ordering rules without a query that
needs them. The cost is that SQLite no longer enforces the link from a step to
its cue, so deleting a cue removes its steps from every automation in the same
transaction.

Migration 38 renames the table, converts existing rows and drops `action_steps`. A delay before
becomes a Wait in front of the cue, a delay after becomes a Wait behind it, and a
zero delay becomes nothing. The same conversion runs when a backup made before
this change is restored.

## Alternatives considered

- **Keep rows, add `parent_step_id` and `branch_index`.** Every read would
  rebuild the tree and every write would diff it, for referential integrity on
  one column.
- **Keep the two delays next to Wait.** Two ways to say the same thing, and the
  delays would be invisible on the canvas.
- **A general graph with nodes and edges.** It allows shapes the editor could not
  lay out on its own and runs that never rejoin. A tree always lays itself out
  from top to bottom.

## Consequences

- One pass of an existing automation plays the same cues at the same times as before.
- The assistant and the RPC contract send `steps` instead of `cues`. Inputs with
  `cues` are rejected.
- Backups written after this change cannot be opened by an older LumaCast.
- Further checks or kinds of wait are new variants in the union, not new tables.
