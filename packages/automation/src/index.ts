// Public entry point for @lumacast/automation (issue #219). This package is
// the automation domain model — Cues, Automations, and Trigger Bindings — the
// headless cue-description helper the automation editor UI renders labels from,
// the Trigger event contract, and (wave W8) the deterministic Automation/Cue
// runtime core: Automation Run bookkeeping, the step tree (waits, parallel
// branches, time decisions), Cancel/Revert, Scope exit sweeps, loop iteration,
// trigger firing, and the progress events a run view is built from. The React provider
// (app/renderer/features/automation/automation-context.tsx) supplies real
// ports and keeps React state orchestration plus persistence/CRUD I/O.
export * from './model';
export * from './steps';
export * from './time-condition';
export * from './trigger-settings';
export * from './trigger-watch';
export * from './describe-cue';
export * from './events';
export * from './runtime';
export * from './run-view';

export * from './playback-schedules';
export * from './schedule-runtime';
