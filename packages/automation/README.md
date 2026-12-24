# @lumacast/automation

Headless cues, automations, triggers and playback schedules. The caller supplies
the clock, persistence and output actions.

## Triggers and cues

`model.ts` lists every trigger type and cue kind; schemas and codecs read those
lists. `trigger-settings.ts` reads what a trigger needs besides its source, such
as a time of day. `trigger-watch.ts` compares what the caller sees now with what
it saw before (minutes, timers, Stream's outputs) and returns the triggers that
fire. What was already so when watching began fires nothing.

Stream keeps its scenes on each computer, so triggers and cues for them also
hold the scene's name.

## Runtime

`runtime.ts` executes step trees. A wait pauses its own list, parallel branches
join when all finish, and decisions read the clock when reached. An aborting
failure stops the run. Revert applies inverses only for cues the run executed.

Playback cues are instant. Slide, timer and Stream cues go to the `perform` port,
and the list they are in waits for it. An automation that keeps setting off its
own trigger is stopped.

`run-view.ts` folds progress events into a view. The runtime keeps no history.
