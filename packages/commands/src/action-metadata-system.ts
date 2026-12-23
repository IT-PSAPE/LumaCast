// Automation definition, project, output, system and reserved actions (main process).
// Assembled with the other domains into `ACTION_METADATA` in `./action-registry`.
import { defineActions } from './actions';

export const SYSTEM_ACTION_METADATA = defineActions('main', {
  // --- Automation defs (main) ---
  'cue.create': {
    title: 'Create cue',
    description: 'Creates a new automation cue definition. Returns the snapshot patch with the new cue.',
    risk: 'write',
  },
  'cue.update': {
    title: 'Update cue',
    description: 'Updates an existing cue’s properties. The cue must exist; returns the snapshot patch with the update.',
    risk: 'broadcast',
  },
  'cue.delete': {
    title: 'Delete cue',
    description: 'Permanently deletes a cue definition, including any trigger bindings pointing at it. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'cue.list': {
    title: 'List cues',
    description: 'Returns every cue definition. Read-only; use to resolve cue ids before calling other automation actions.',
    risk: 'read',
  },
  'automation.create': {
    title: 'Create automation',
    description: 'Creates a new automation: an ordered list of steps. A step is a cue to apply, a wait, a parallel step whose branches (at least two) run together and are all finished before the next step, or a decision that follows the first path whose time-of-day condition holds, otherwise its otherwise list. Branches and paths hold further steps. Cues must already exist; steps, branches and paths may leave out their ids. Returns the snapshot patch with the new automation.',
    risk: 'write',
  },
  'automation.update': {
    title: 'Update automation',
    description: 'Updates an existing automation’s properties or replaces all of its steps. Steps are cues, waits, parallel steps (branches that run together) and decisions on the time of day, and may be nested; send the whole list, with the ids of steps you keep. The automation must exist; returns the snapshot patch with the update.',
    risk: 'broadcast',
  },
  'automation.delete': {
    title: 'Delete automation',
    description: 'Permanently deletes an automation definition. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'automation.setOrder': {
    title: 'Reorder automation',
    description: 'Moves an automation to a new position in the automation list. Returns the snapshot patch with the new order.',
    risk: 'write',
  },
  'automation.list': {
    title: 'List automations',
    description: 'Returns every automation definition. Read-only; use to resolve automation ids before calling automation.run.',
    risk: 'read',
  },
  'triggerBinding.create': {
    title: 'Create trigger binding',
    description: 'Creates a binding that runs a cue or automation when something happens: a slide, item, overlay or media, a time of day, a timer, a Stream scene or output, a page being opened, or launch. Returns the snapshot patch with the new binding.',
    risk: 'broadcast',
  },
  'triggerBinding.delete': {
    title: 'Delete trigger binding',
    description: 'Permanently deletes a trigger binding. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'triggerBinding.list': {
    title: 'List trigger bindings',
    description: 'Returns every trigger binding. Read-only; use to inspect what fires in response to a given trigger event.',
    risk: 'read',
  },
  'schedule.save': {
    title: 'Save playback schedule',
    description: 'Creates or updates a playback schedule (identified by the schedule’s own id). Returns the snapshot patch with the saved schedule.',
    risk: 'broadcast',
  },
  'schedule.delete': {
    title: 'Delete playback schedule',
    description: 'Permanently deletes a playback schedule. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'schedule.list': {
    title: 'List playback schedules',
    description: 'Returns every playback schedule. Read-only.',
    risk: 'read',
  },
  // --- Project (main) ---
  'project.getSnapshot': {
    title: 'Get project snapshot',
    description: 'Returns the full current application snapshot (every playlist, item, slide, theme, overlay, stage, and automation definition). Read-only; expensive relative to the scoped list/get actions — prefer those when only one domain is needed.',
    risk: 'read',
  },
  'project.getOverview': {
    title: 'Get project overview',
    description: 'Returns a lightweight summary of the project (counts and titles) without the full per-domain detail of project.getSnapshot. Read-only; use for orientation before drilling into a specific domain.',
    risk: 'read',
  },
  'project.search': {
    title: 'Search project',
    description: 'Searches across playlists, items, and slides by text query and returns matching refs. Read-only.',
    risk: 'read',
  },
  'project.exportBundle': {
    title: 'Export bundle',
    description: 'Writes the chosen presentations, lyrics, themes, overlays, stages and automations to a portable .cst file at the given filesystem path. Item themes, the cues automations use and the triggers on exported slides go with them; media files go in only when includeMedia is true. Playlists, devices, outputs and settings never do. Writes outside the project, so treat as a filesystem access. Returns the written file path and how many things it holds.',
    risk: 'filesystem',
  },
  'project.inspectBundle': {
    title: 'Inspect import bundle',
    description: 'Reads a bundle file from the filesystem without importing it. Reports what already exists here (same name and kind) and what needs connecting: overlays, stages or automations its cues point at, and missing media files. Call before project.importBundle to choose Keep both, Replace or Skip for each conflict. Returns the inspection report.',
    risk: 'filesystem',
  },
  'project.importBundle': {
    title: 'Import bundle',
    description: 'Imports a previously inspected bundle. Each conflict is kept as a second copy, replaces the one here, or is skipped (the default). Missing links never block the import: anything not connected now waits, and each place that uses it shows a warning. Returns the project and what still needs connecting.',
    risk: 'destructive',
  },
  'project.restoreBackup': {
    title: 'Restore project backup',
    description: 'Restores the project database from a validated backup, replacing current project state. The pre-recovery database is retained as a timestamped sibling file, but this is not routine undo. Returns the restored project row counts.',
    risk: 'destructive',
  },
  // --- Output (main) ---
  'output.setEnabled': {
    title: 'Enable or disable output',
    description: 'Turns the named output (audience or stage) on or off, wherever it is assigned: NDI, a display or Stream. This changes what is currently broadcast. Returns the resulting output state.',
    risk: 'broadcast',
  },
  'output.getState': {
    title: 'Get output state',
    description: 'Returns whether each NDI output is currently enabled. Read-only.',
    risk: 'read',
  },
  'output.getConfigs': {
    title: 'Get output configs',
    description: 'Returns the configuration (resolution, frame rate, name, etc.) for every NDI output. Read-only.',
    risk: 'read',
  },
  'output.updateConfig': {
    title: 'Update output config',
    description: 'Changes the configuration of a named NDI output. Can change what viewers of that output see (e.g. resolution), so treat as changing what is live. Returns the updated config map.',
    risk: 'broadcast',
  },
  'output.getDiagnostics': {
    title: 'Get output diagnostics',
    description: 'Returns NDI sender diagnostics: active senders, frame telemetry, and availability drop counts per output. Read-only.',
    risk: 'read',
  },
  // --- System (main) ---
  'clipboard.read': {
    title: 'Read clipboard',
    description: 'Returns the current system clipboard text contents. Read-only.',
    risk: 'read',
  },
  'clipboard.write': {
    title: 'Write clipboard',
    description: 'Replaces the system clipboard text contents with the given string.',
    risk: 'write',
  },
  'logs.listSessions': {
    title: 'List log sessions',
    description: 'Returns a summary of every recorded log session (file path, start time, size). Read-only.',
    risk: 'read',
  },
  'logs.readSession': {
    title: 'Read log session',
    description: 'Reads a page of log lines from a given session file, starting at the given offset. The file path must come from logs.listSessions. Returns the requested lines and whether more remain.',
    risk: 'read',
  },
  'logs.getCurrentPath': {
    title: 'Get current log path',
    description: 'Returns the file path of the actively-written log session, or null if logging to a file is unavailable. Read-only.',
    risk: 'read',
  },
  'logs.getSystemMetrics': {
    title: 'Get system metrics',
    description: 'Returns a snapshot of current system resource usage (CPU, memory, and related process metrics). Read-only.',
    risk: 'read',
  },
  // --- Reserved for upcoming features (main) ---
  'document.extractText': {
    title: 'Extract document text',
    description: 'Extracts plain text from a document file (e.g. PDF or Word) on the user’s filesystem, outside the media library, for use as slide content. Returns the extracted text.',
    risk: 'filesystem',
  },
});
