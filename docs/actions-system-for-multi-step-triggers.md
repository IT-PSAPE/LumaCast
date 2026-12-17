# Automation: Automations, Cues, and Triggers

How operators start effects from slides, and compose them into automations. The words are defined in [`CONTEXT.md`](../CONTEXT.md); the reasons are in [ADR-0001](adr/0001-macro-is-the-scope-and-lifecycle-unit.md) and [ADR-0149](adr/0149-automation-steps-are-a-tree.md).

## Concepts

### Cue

A **cue** is the smallest automation atom: a `(kind, payload, failurePolicy)` triple, for example "Activate overlay → Lower Third 1".

- Cues have **no user-facing name**. The UI derives a label from kind and target (see [`describe-cue.ts`](../packages/automation/src/describe-cue.ts)).
- Cues are **flyweight**: the same triple only ever has one row in `cues`, deduplicated by `ensureCue()` in the provider.
- Cues are **not directly managed**. They appear through the slide's Automation submenu and the automation editor.

### Automation

An **automation** is a named tree of steps, with a scope, what happens when it leaves that scope, and looping. It lives in the Automations bin of the Program panel.

| Step | What it does |
| --- | --- |
| Cue | Applies one effect |
| Wait | Pauses the list it is in, and nothing else |
| Parallel | Starts its branches together and goes on when all have finished |
| Decision | Checks the time of day and follows exactly one path; Otherwise is always last |

### Trigger binding

A **trigger binding** starts a cue or an automation from a slide (`slide.take`, `slide.activate`, `slide.exit`) or when LumaCast starts (`app.startup`). Bindings are made from the slide's context menu, the automation's card, or the trigger at the top of the flow.

## Execution

[`runtime.ts`](../packages/automation/src/runtime.ts) runs automations without React. [`AutomationProvider`](../apps/cast/renderer/features/automation/automation-context.tsx) gives it playback, a clock, the time of day and a place to report progress.

- A cue that fails with `failurePolicy: 'abort'` stops the whole run, every branch included. With `continue` the run carries on.
- Revert undoes the applied cues in the reverse of the order they were first applied, across all branches.
- Runs live in the renderer, so reloading it stops them.

## Data model

```
cues
  id, kind, payload_json, failure_policy, created_at, updated_at

automations
  id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, steps_json, order_index, created_at, updated_at

trigger_bindings
  id, trigger_type, source_id, target_type, target_id, config_json, enabled, created_at, updated_at
```

Until migration 38, automations were called macros and stored in `actions`, with their cues and delays in `action_steps`. Older databases and backups are converted when they are opened.

## Out of scope

- **Waits for media, a timer or the operator.** Further kinds of wait are new variants in the step union.
- **Decisions on anything but the time of day.**
- **Starting an automation from another one.** The Lifecycle control cue can only stop one.
- **A "Cues" bin.** Cues are value objects, not assets.
- **User-defined keyboard shortcuts as triggers.** They need conflict rules with the built-in ones.
