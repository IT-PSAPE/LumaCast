/**
 * Channel names for the cast-local renderer bridge. Constants only (no Node or
 * Electron imports) so the sandboxed preload bundle can import it.
 */
export const RECOVERY_CHANNELS = {
  reportLiveState: 'cast:recovery:report-live-state',
  takeRecoveryInfo: 'cast:recovery:take-info',
  reloadRenderer: 'cast:recovery:reload-renderer',
} as const;

export const PROJECT_CHANNELS = {
  /** The whole open project as JSON text, which crosses into the page in one piece. */
  readText: 'cast:project:read-text',
} as const;

export const PATH_GRANT_CHANNELS = {
  grantDroppedPath: 'cast:path-grants:dropped',
} as const;

export const SESSION_CHANNELS = {
  /** The window's answer to a session event that came with a number: another project is open now. */
  projectChangeHeard: 'cast:session:project-change-heard',
} as const;

export const STREAM_CHANNELS = {
  /** Starts the stream runtime in main. Resolves once its IPC handlers exist. */
  start: 'cast:stream:start',
  prepareShortcuts: 'cast:stream:prepare-shortcuts',
} as const;

export const OUTPUT_DISPLAY_CHANNELS = {
  list: 'cast:output-displays:list',
  changed: 'cast:output-displays:changed',
} as const;

export const OUTPUT_SHORTCUT_CHANNELS = {
  set: 'cast:output-shortcuts:set',
  activated: 'cast:output-shortcuts:activated',
  capture: 'cast:output-shortcuts:capture',
} as const;

/** A connected display, as the output settings list it. */
export interface OutputDisplay {
  id: string;
  name: string;
  width: number;
  height: number;
  /** LumaCast's own window is on this display. */
  hostsWorkbench: boolean;
}

const OUTPUT_WINDOW_NAME = /^lumacast-output:([^:]+):/;

/** The display an output window's name asks for, or null for any other window. The renderer builds the same name. */
export function parseOutputWindowName(frameName: string): string | null {
  return OUTPUT_WINDOW_NAME.exec(frameName)?.[1] ?? null;
}
