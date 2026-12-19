# @lumacast/automation

Headless cues, automations, triggers and playback schedules. The caller supplies
the clock, persistence and output actions.

## Runtime

`runtime.ts` executes step trees. A wait pauses its own list, parallel branches
join when all finish, and decisions read the clock when reached. An aborting
failure stops the run. Revert applies inverses only for cues the run executed.

`run-view.ts` folds progress events into a view. The runtime keeps no history.
